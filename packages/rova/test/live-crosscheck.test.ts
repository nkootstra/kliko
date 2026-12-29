/**
 * Opt-in cross-check of a municipality moving to ROVA, per plan (`crossCheck.ts`): Leusden (#388) and De Bilt. Never
 * part of the nightly run. De Bilt's plan runs with `KLIKO_CROSSCHECK=debilt` and adds its two rules (GRIP's refusal,
 * unmapped types; see `crossCheck.ts`); everything below holds for both, with De Bilt in place of Leusden.
 *
 * Leusden: opt-in cross-check, never part of the nightly run (`scripts/live-run.ts` runs `test/live.test.ts`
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
 * check at once, and a stopped check still reports its counts, marked `incomplete`. Counts only, in one line, with the
 * names of the streams no rule maps (`streams`); addresses stay in memory. To learn only those names, a run with
 * `KLIKO_CROSSCHECK_HOMES=10 KLIKO_CROSSCHECK_DRAWS=15` is enough: it reports them and ends as `noBaseline`.
 */
import { assert, describe, it } from "@effect/vitest"
import { MijnAfvalwijzer } from "@kliko/mijnafvalwijzer"
import { Pdok } from "@kliko/pdok"
import { LiveSample } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import { Registry, Rova } from "../src/index.ts"
import { DE_BILT, extra, type Judged, judgeHome, LEUSDEN, type Plan, planFor, reported, Stopped, streamCounts, strictVerdict } from "./crossCheck.ts"
import { type Home, MAX_DRAWS, MIN_BASELINE, tally, verdict } from "./leusdenCrossCheck.ts"

const http = FetchHttpClient.layer
const sites = Layer.mergeAll(
  Rova.layer,
  MijnAfvalwijzer.layer.pipe(Layer.provide(Pdok.layerRegister()))
).pipe(Layer.provideMerge(http))

const PACE = "1100 millis"

/** One home: drawn (PDOK, seeded), then judged at both sites (`crossCheck.ts`). */
const checkHome = (plan: Plan, year: number, rovaId: number, seen: Ref.Ref<ReadonlySet<string>>) =>
  Effect.gen(function*() {
    const drawn = yield* LiveSample.randomAddress({ code: plan.code }).pipe(
      Effect.mapError((e) => new Stopped({ reason: `pdok: ${e.reason}${LiveSample.isRefused(e) ? ` (${LiveSample.refusedWording(e)})` : ""}` }))
    )
    yield* Effect.sleep(PACE)
    if (Option.isNone(drawn)) return { home: { miss: "drawEmpty" }, unmapped: false } satisfies Judged
    const s = drawn.value
    // In memory only: the key is an address.
    const key = `${s.input.postCode} ${s.input.houseNumber} ${s.input.houseLetter} ${s.input.addition}`
    if ((yield* Ref.get(seen)).has(key)) return { home: { miss: "repeat" }, unmapped: false } satisfies Judged
    yield* Ref.update(seen, (all) => new Set([...all, key]))
    return yield* judgeHome(plan, year, rovaId, { ...s.input, houseNumber: String(s.input.houseNumber) }, Effect.sleep(PACE))
  })

/** The check for one plan: Leusden's assertions and report line, and a strict plan's counts and verdict besides. */
const crossCheck = (plan: Plan, draws: number) =>
  Effect.gen(function*() {
    const year = yield* Config.Int("KLIKO_CROSSCHECK_YEAR").pipe(Config.withDefault(2027))
    const wanted = yield* Config.Int("KLIKO_CROSSCHECK_HOMES").pipe(Config.withDefault(MIN_BASELINE))
    // ROVA's number for the municipality, from the registry: upcoming on main, served once admitted.
    const rovaId = Arr.findFirst([...Registry.registry.served, ...Registry.registry.upcoming], (e) => e.municipality.code === plan.code)
      .pipe(Option.flatMap((e) => Option.fromNullishOr(e.rovaId)))
    assert.isTrue(Option.isSome(rovaId), `ROVA's registry has no number for ${plan.name}`)
    if (Option.isNone(rovaId)) return
    // Each home is kept as it comes, so a check that stops still reports what it has.
    const judged: Array<Judged> = []
    const homes = (): ReadonlyArray<Home> => Arr.map(judged, (j) => j.home)
    const seen = yield* Ref.make<ReadonlySet<string>>(new Set())
    const run = Effect.gen(function*() {
      while (judged.length < draws && tally(homes()).baseline < wanted) judged.push(yield* checkHome(plan, year, rovaId.value, seen))
    })
    const stopped = yield* run.pipe(
      Effect.as(Option.none<string>()),
      Effect.catchTag("Stopped", (e) => Effect.succeed(Option.some(e.reason)))
    )
    const all = tally(homes())
    const x = extra(judged)
    const v = Option.isSome(stopped) ? "incomplete" : plan.strict ? strictVerdict(all, x) : verdict(all)
    LiveSample.report({
      crosscheck: `${plan.name}: MijnAfvalwijzer Oct-Dec ${year - 1} against ROVA ${year}`,
      code: plan.code,
      verdict: v,
      ...all,
      ...reported(plan, x),
      streams: streamCounts(judged),
      ...Option.match(stopped, { onNone: () => ({}), onSome: (r) => ({ incomplete: true, stopped: r }) })
    })
    assert.isTrue(Option.isNone(stopped), `stopped: ${Option.getOrElse(stopped, () => "")}`)
    assert.notStrictEqual(
      v,
      "noBaseline",
      `fewer than ${MIN_BASELINE} homes could be compared: regular days at MijnAfvalwijzer in October to December ${year - 1} ` +
        `on a page reaching back before 1 December. After New Year, or on trimmed pages, there is nothing to compare. ` +
        `Never admit on it. Counts: ${JSON.stringify({ ...all, ...reported(plan, x) })}`
    )
    assert.notStrictEqual(v, "unknown", `a compared home had an unmapped type, or GRIP refused a home ROVA has days for: ${JSON.stringify({ ...all, ...x })}`)
    assert.strictEqual(v, "pass", `homes with late-${year - 1} days missing at ROVA, or losing a type: ${JSON.stringify({ ...all, ...reported(plan, x) })}`)
  })

const selected = Option.map(planFor({ live: process.env["KLIKO_LIVE"], crosscheck: process.env["KLIKO_CROSSCHECK"] }), (p) => p.id)
const draws = Number(process.env["KLIKO_CROSSCHECK_DRAWS"] ?? String(MAX_DRAWS))
const limit = draws * 6_000 + 30_000

describe.skipIf(!Option.contains(selected, LEUSDEN.id))("live cross-check: Leusden at MijnAfvalwijzer and ROVA", () => {
  it.live("the same homes at both", () => crossCheck(LEUSDEN, draws).pipe(Effect.provide(sites)), limit)
})

describe.skipIf(!Option.contains(selected, DE_BILT.id))("live cross-check: De Bilt at MijnAfvalwijzer and ROVA", () => {
  it.live("the same homes at both", () => crossCheck(DE_BILT, draws).pipe(Effect.provide(sites)), limit)
})
