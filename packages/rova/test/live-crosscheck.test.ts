/**
 * Opt-in cross-check for Leusden, never part of the nightly run (`scripts/live-run.ts` runs `test/live.test.ts`
 * only). For the same random Leusden homes (PDOK, seeded), each home's regular types at MijnAfvalwijzer in October to
 * December of the year before (Remondis's calendar, the baseline) against its days at ROVA in the year. It counts
 * the homes with baseline days that ROVA knows without a day, the homes that lost a type, and the types lost per home
 * (`leusdenCrossCheck.ts`). #84's second admission check; the first is the 30-home live run. Skipped unless both
 * `KLIKO_LIVE=1` and `KLIKO_CROSSCHECK=leusden` are set.
 *
 *   KLIKO_LIVE=1 KLIKO_CROSSCHECK=leusden KLIKO_LIVE_SEED=<seed> KLIKO_LIVE_REPORT=/tmp/leusden.jsonl \
 *     bunx vitest run --project rova test/live-crosscheck.test.ts
 *   KLIKO_CROSSCHECK_HOMES=30 KLIKO_CROSSCHECK_DRAWS=90 KLIKO_CROSSCHECK_YEAR=2027 ...   # the defaults
 *
 * Run it holding both the `rova` and the `mijnafvalwijzer` platform lock, each taken by you and released only by you
 * (a wrapper with one trap per lock does this; never remove a lock you did not take).
 *
 * Run it on or before 31 December of the year before. A MijnAfvalwijzer page holds the current and next calendar
 * year only (`packages/mijnafvalwijzer/src/operations/schedules.ts`), so from 1 January the baseline is gone. Some
 * municipalities' pages also drop this year's past dates, so the earlier in December, the more baseline. Without at
 * least 30 compared homes the check fails as "no baseline", never passes. A home is compared only when its page still
 * shows a regular day before 1 December; the report gives how far back the pages reach (`earliest`, a date only, and
 * `reachBeforeDecember`) and how many homes were left out (`dropped`). An address drawn twice is asked once
 * (`repeat`), so no home counts twice towards the 30.
 *
 * Both sites are asked directly, past the registries: Leusden is not in MijnAfvalwijzer's registry, and ROVA's
 * collector refuses it until it is served. About one request a second. Any failure other than "not found" stops the
 * check at once, and a stopped check still reports its counts, marked `incomplete`. Counts only, in one line;
 * addresses stay in memory.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Collector, PickupType, PlainDate } from "@kliko/core"
import { MijnAfvalwijzer, Registry as MawRegistry } from "@kliko/mijnafvalwijzer"
import { Pdok } from "@kliko/pdok"
import { LiveSample } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import { Registry, Rova } from "../src/index.ts"
import { compare, type Days, type Home, MAX_DRAWS, MIN_BASELINE, tally, verdict } from "./leusdenCrossCheck.ts"

const http = FetchHttpClient.layer
const sites = Layer.mergeAll(
  Rova.layer,
  MijnAfvalwijzer.layer.pipe(Layer.provide(Pdok.layerRegister()))
).pipe(Layer.provideMerge(http))

const PACE = "1100 millis"
const LEUSDEN = "0327"

/** Leusden as a MijnAfvalwijzer entry with the shared type rules only, as the live test's candidates. */
const leusdenAtMaw = Schema.decodeSync(MawRegistry.Entry)({
  ...Arr.headNonEmpty(MawRegistry.entries),
  id: "crosscheckleusden",
  name: "Leusden (cross-check)",
  served: [{ code: LEUSDEN, name: "Leusden" }],
  excluded: [],
  types: {}
})

/** Stops the check: a reason in fixed words, never an address. */
class Stopped extends Schema.TaggedError<Stopped>()("Stopped", { reason: Schema.String }) {}

const toDays = (schedules: ReadonlyArray<{ readonly type: PickupType.PickupType; readonly dates: ReadonlyArray<string> }>): ReadonlyArray<Days> =>
  Arr.map(schedules, (s) => ({ key: PickupType.key(s.type), unverified: PickupType.isUnverified(s.type), dates: s.dates }))

/** One home: drawn, asked at MijnAfvalwijzer for the year before's last quarter, and at ROVA for the year. */
const checkHome = (year: number, rovaId: number, seen: Ref.Ref<ReadonlySet<string>>) =>
  Effect.gen(function*() {
    const maw = (yield* MijnAfvalwijzer).forEntry(leusdenAtMaw)
    const rova = yield* Rova
    const drawn = yield* LiveSample.randomAddress({ code: LEUSDEN }).pipe(
      Effect.mapError((e) => new Stopped({ reason: `pdok: ${e.reason}${LiveSample.isRefused(e) ? ` (${LiveSample.refusedWording(e)})` : ""}` }))
    )
    yield* Effect.sleep(PACE)
    if (Option.isNone(drawn)) return { miss: "drawEmpty" } as Home
    const s = drawn.value
    // In memory only: the key is an address.
    const key = `${s.input.postCode} ${s.input.houseNumber} ${s.input.houseLetter} ${s.input.addition}`
    if ((yield* Ref.get(seen)).has(key)) return { miss: "repeat" } as Home
    yield* Ref.update(seen, (all) => new Set([...all, key]))
    const query = yield* Address.toQuery({ ...s.input, houseNumber: String(s.input.houseNumber) }).pipe(
      Effect.mapError(() => new Stopped({ reason: "a drawn address is not a valid query" }))
    )
    const atMaw = yield* maw.findAddresses(query).pipe(
      Effect.map(Option.some),
      Effect.catchTag("AddressNotFound", () => Effect.succeedNone),
      Effect.mapError((e) => new Stopped({ reason: `mijnafvalwijzer findAddresses: ${e._tag}` }))
    )
    yield* Effect.sleep(PACE)
    if (Option.isNone(atMaw)) return { miss: "notAtMaw" } as Home
    const picked = yield* Effect.option(Collector.selectAddress(query, atMaw.value))
    if (Option.isNone(picked)) return { miss: "unitMissing" } as Home
    const before = yield* maw.schedules({
      addressId: picked.value.id,
      // The whole year before, so the report shows how far back the page reaches; the baseline is October on.
      from: PlainDate.PlainDate.make(`${year - 1}-01-01`),
      to: PlainDate.lastOfYear(year - 1)
    }).pipe(Effect.mapError((e) => new Stopped({ reason: `mijnafvalwijzer schedules: ${e._tag}` })))
    // MijnAfvalwijzer's page was read once for both (`PAGE_TTL`): no pause needed before ROVA.
    const found = yield* rova.findAddresses(query).pipe(
      Effect.map(Option.some),
      Effect.catchTag("AddressNotFound", () => Effect.succeedNone),
      Effect.mapError((e) => new Stopped({ reason: `rova findAddresses: ${e._tag}` }))
    )
    yield* Effect.sleep(PACE)
    if (Option.isNone(found)) return compare(toDays(before), { kind: "unknown" }, year)
    if (found.value.rovaMunicipalityId !== rovaId) return compare(toDays(before), { kind: "elsewhere" }, year)
    const after = yield* rova.schedules({
      addressId: found.value.address.id,
      from: PlainDate.PlainDate.make(`${year}-01-01`),
      to: PlainDate.lastOfYear(year)
    }).pipe(Effect.mapError((e) => new Stopped({ reason: `rova schedules: ${e._tag}` })))
    yield* Effect.sleep(PACE)
    return compare(toDays(before), { kind: "known", days: toDays(after) }, year)
  })

describe.skipIf(process.env["KLIKO_LIVE"] !== "1" || process.env["KLIKO_CROSSCHECK"] !== "leusden")("live cross-check: Leusden at MijnAfvalwijzer and ROVA", () => {
  const draws = Number(process.env["KLIKO_CROSSCHECK_DRAWS"] ?? String(MAX_DRAWS))

  it.live("the same homes at both", () =>
    Effect.gen(function*() {
      const year = yield* Config.Int("KLIKO_CROSSCHECK_YEAR").pipe(Config.withDefault(2027))
      const wanted = yield* Config.Int("KLIKO_CROSSCHECK_HOMES").pipe(Config.withDefault(MIN_BASELINE))
      // ROVA's number for Leusden, from the registry: upcoming on main, served once #84 is in.
      const rovaId = Arr.findFirst([...Registry.registry.served, ...Registry.registry.upcoming], (e) => e.municipality.code === LEUSDEN)
        .pipe(Option.flatMap((e) => Option.fromNullishOr(e.rovaId)))
      assert.isTrue(Option.isSome(rovaId), "ROVA's registry has no number for Leusden")
      if (Option.isNone(rovaId)) return
      // Each home is kept as it comes, so a check that stops still reports what it has.
      const homes: Array<Home> = []
      const seen = yield* Ref.make<ReadonlySet<string>>(new Set())
      const run = Effect.gen(function*() {
        while (homes.length < draws && tally(homes).baseline < wanted) homes.push(yield* checkHome(year, rovaId.value, seen))
      })
      const stopped = yield* run.pipe(
        Effect.as(Option.none<string>()),
        Effect.catchTag("Stopped", (e) => Effect.succeed(Option.some(e.reason)))
      )
      const all = tally(homes)
      const v = Option.isSome(stopped) ? "incomplete" : verdict(all)
      LiveSample.report({
        crosscheck: `Leusden: MijnAfvalwijzer Oct-Dec ${year - 1} against ROVA ${year}`,
        code: LEUSDEN,
        verdict: v,
        ...all,
        ...Option.match(stopped, { onNone: () => ({}), onSome: (r) => ({ incomplete: true, stopped: r }) })
      })
      assert.isTrue(Option.isNone(stopped), `stopped: ${Option.getOrElse(stopped, () => "")}`)
      assert.notStrictEqual(
        v,
        "noBaseline",
        `fewer than ${MIN_BASELINE} homes could be compared: regular days at MijnAfvalwijzer in October to December ${year - 1} ` +
          `on a page reaching back before 1 December. After New Year, or on trimmed pages, there is nothing to compare. ` +
          `Never admit on it. Counts: ${JSON.stringify(all)}`
      )
      assert.strictEqual(v, "pass", `homes with late-${year - 1} days missing at ROVA, or losing a type: ${JSON.stringify(all)}`)
    }).pipe(Effect.provide(sites)), draws * 6_000 + 30_000)
})
