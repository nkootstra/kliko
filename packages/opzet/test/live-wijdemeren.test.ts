/**
 * Opt-in check that Wijdemeren (1696) has moved to Hilversum (0402) everywhere Kliko routes by, never part of the
 * nightly run (`scripts/live-run.ts` runs `test/live.test.ts` only). It is the condition for #332 and then #158, and runs
 * from main before both: it needs neither.
 *
 * It draws seeded random addresses from former Wijdemeren's towns (`TOWNS`, by town, never by municipality code, so the
 * same homes are drawn before and after the move). For each home it counts three things:
 * - the code of PDOK's address document (`type:adres`, which the live samplers draw)
 * - the codes of PDOK's postcode document (`type:postcode`, through the locator Kliko routes by)
 * - GAD's `gemeenteId` for the address (which Opzet's lookup checks against `served`)
 *
 * It also counts PDOK's address documents under 1696 once (`oldHolds`) and reports it beside the towns' holds summed:
 * before the move the two should be equal (the town list is complete); after it `oldHolds` should be 0.
 *
 * Three outcomes (`wijdemerenSwitch.verdict`); only `moved` passes:
 * - moved: at least 30 homes at 0402 in all three, and no address document left under 1696
 * - not moved: any 1696 anywhere, including any address document still under 1696
 * - cannot judge: a refusal, an outage, too few homes, or a home unknown at GAD or placed elsewhere
 *
 * Skipped unless both `KLIKO_LIVE=1` and `KLIKO_SWITCHCHECK=wijdemeren` are set. Hold the `opzet` platform lock, taken
 * and released by you.
 *
 *   KLIKO_LIVE=1 KLIKO_SWITCHCHECK=wijdemeren KLIKO_LIVE_SEED=<seed> KLIKO_LIVE_REPORT=/tmp/wijdemeren.jsonl \
 *     bunx vitest run --project opzet test/live-wijdemeren.test.ts
 *   KLIKO_SWITCHCHECK_HOMES=30 KLIKO_SWITCHCHECK_DRAWS=60 ...   # the defaults
 *
 * Bounded and paced: seven counts first (six towns, and 1696), then at most `KLIKO_SWITCHCHECK_DRAWS` draws. Each
 * home takes three requests about a second apart: PDOK's address draw, PDOK's postcode (the locator makes one search,
 * `Pdok.ts` `municipalities`), GAD. An address drawn twice is asked once (`repeat`), so no home counts twice. The first refusal (403, 429), outage or unreadable answer
 * stops the check at once, and it reports `cannotJudge` with the reason in fixed words. Counts only, in one line;
 * addresses stay in memory.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, type Locator } from "@kliko/core"
import { Pdok } from "@kliko/pdok"
import { LiveSample } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import { defaults } from "../src/Config.ts"
import { deployments } from "../src/Deployment.ts"
import { matches } from "../src/operations/findAddresses.ts"
import { makeCaller } from "../src/operations/request.ts"
import { noRetries } from "../src/Retry.ts"
import * as Wire from "../src/schemas/Wire.ts"
import { gadCode, type Home, MAX_DRAWS, MIN_HOMES, OLD, tally, TOWNS, townAt, verdict } from "./wijdemerenSwitch.ts"

const http = FetchHttpClient.layer
const PACE = "1100 millis"
/** PDOK refuses a `start` past this (`LiveSample.MAX_START`): a town that large cannot be drawn by offset. */
const MAX_START = LiveSample.MAX_START

/** Stops the check: a reason in fixed words, never an address. */
class Stopped extends Schema.TaggedError<Stopped>()("Stopped", { reason: Schema.String }) {}

const Doc = Schema.Struct({
  postcode: Schema.optionalKey(Schema.String),
  huisnummer: Schema.optionalKey(Schema.Number),
  huisletter: Schema.optionalKey(Schema.String),
  huisnummertoevoeging: Schema.optionalKey(Schema.String),
  gemeentecode: Schema.optionalKey(Schema.String)
})
const Docs = Schema.Struct({ response: Schema.Struct({ numFound: Schema.Number, docs: Schema.Array(Doc) }) })

/** One page of PDOK's address documents in a town (by name, never by municipality code), or under a code. */
const townSearch = (town: string, rows: number, start: number, filter: string = `woonplaatsnaam:"${town}"`) =>
  Effect.gen(function*() {
    const client = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk)
    const request = HttpClientRequest.get(Pdok.BASE_URL).pipe(
      HttpClientRequest.setUrlParams({
        q: "*",
        fq: ["type:adres", LiveSample.WITH_POSTCODE, filter],
        fl: "postcode,huisnummer,huisletter,huisnummertoevoeging,gemeentecode",
        rows: String(rows),
        start: String(start)
      })
    )
    const body = yield* client.execute(request).pipe(
      Effect.flatMap(HttpClientResponse.schemaBodyJson(Docs)),
      Effect.mapError((e) => {
        const status = "response" in e && e.response !== undefined ? ` HTTP ${e.response.status}` : ""
        return new Stopped({ reason: `pdok address documents: ${e._tag}${status}` })
      })
    )
    yield* Effect.sleep(PACE)
    return body.response
  })

const checkHome = (
  holds: ReadonlyArray<number>,
  draws: LiveSample.Draws,
  locator: Locator.Interface,
  gad: (path: string) => Effect.Effect<ReadonlyArray<Wire.AddressData>, Stopped>,
  seen: Ref.Ref<ReadonlySet<string>>
) =>
  Effect.gen(function*() {
    const total = Arr.reduce(holds, 0, (a, b) => a + b)
    const t = townAt(holds, yield* draws.nextInt("wijdemeren-town", 0, total))
    const town = TOWNS[t] ?? TOWNS[0]
    const page = yield* townSearch(town, 1, yield* draws.nextInt(`wijdemeren|${town}`, 0, holds[t] ?? 0))
    const doc = Arr.head(page.docs)
    if (Option.isNone(doc) || doc.value.postcode === undefined || doc.value.huisnummer === undefined) {
      return { miss: "drawEmpty" } as Home
    }
    const d = doc.value
    // In memory only: the key is an address.
    const key = `${d.postcode} ${d.huisnummer} ${d.huisletter ?? ""} ${d.huisnummertoevoeging ?? ""}`
    if ((yield* Ref.get(seen)).has(key)) return { miss: "repeat" } as Home
    yield* Ref.update(seen, (all) => new Set([...all, key]))
    const query = yield* Effect.option(Address.toQuery({
      postCode: (d.postcode ?? "").replace(/\s+/g, "").toUpperCase(),
      houseNumber: String(d.huisnummer),
      houseLetter: d.huisletter ?? "",
      addition: d.huisnummertoevoeging ?? ""
    }))
    if (Option.isNone(query)) return { miss: "notAQuery" } as Home
    // The locator's own lookup: PDOK's postcode document, exactly as Kliko routes a question.
    const located = yield* locator.municipalities(query.value.postCode).pipe(
      Effect.mapError((e) => new Stopped({ reason: `pdok postcode documents: ${e.reason}` }))
    )
    yield* Effect.sleep(PACE)
    const list = yield* gad(`/adressen/${encodeURIComponent(query.value.postCode)}:${encodeURIComponent(query.value.houseNumber)}`)
    yield* Effect.sleep(PACE)
    const units = Arr.filter(list, (data) => data.bagid.trim() !== "" && matches(query.value, data))
    const codes = Arr.sort(Arr.dedupe(Arr.map(units, (u) => gadCode(u.gemeenteId))), (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0)
    return {
      address: d.gemeentecode ?? "none",
      postcode: Arr.sort(Arr.dedupe(Arr.map(located, (m) => String(m.code))), (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0),
      gad: codes.length === 0 ? "notFound" : codes.join("+")
    } as Home
  })

describe.skipIf(process.env["KLIKO_LIVE"] !== "1" || process.env["KLIKO_SWITCHCHECK"] !== "wijdemeren")("live switch check: Wijdemeren into Hilversum", () => {
  const maxDraws = Number(process.env["KLIKO_SWITCHCHECK_DRAWS"] ?? String(MAX_DRAWS))

  it.live("former Wijdemeren homes at PDOK (both document types) and GAD", () =>
    Effect.gen(function*() {
      const wanted = yield* Config.Int("KLIKO_SWITCHCHECK_HOMES").pipe(Config.withDefault(MIN_HOMES))
      const deployment = Arr.findFirst(deployments, (d) => d.id === "gad")
      assert.isTrue(Option.isSome(deployment), "no GAD deployment in the registry")
      if (Option.isNone(deployment)) return
      const caller = makeCaller(yield* HttpClient.HttpClient, defaults, noRetries)
      const gad = (path: string) =>
        caller({ operation: "findAddresses", host: deployment.value.host, path, response: Wire.AddressList }).pipe(
          Effect.mapError((e) => new Stopped({ reason: `gad: ${e._tag}${e._tag === "UpstreamHttpError" ? ` HTTP ${e.status}` : ""}` }))
        )
      const locator = yield* Pdok.make()
      const draws = yield* Effect.flatMap(LiveSample.runSeed, LiveSample.makeDraws)
      const homes: Array<Home> = []
      const holds: Array<number> = []
      const seen = yield* Ref.make<ReadonlySet<string>>(new Set())
      let oldHolds: number | null = null
      const run = Effect.gen(function*() {
        for (const town of TOWNS) holds.push((yield* townSearch(town, 0, 0)).numFound)
        oldHolds = (yield* townSearch("", 0, 0, `gemeentecode:${OLD}`)).numFound
        const tooLarge = Arr.filter(holds, (n) => n > MAX_START).length
        if (tooLarge > 0) return yield* new Stopped({ reason: `${tooLarge} town(s) past PDOK's offset limit` })
        if (Arr.reduce(holds, 0, (a, b) => a + b) === 0) return yield* new Stopped({ reason: "PDOK knows no address in these towns" })
        while (homes.length < maxDraws && tally(homes).homes < wanted) homes.push(yield* checkHome(holds, draws, locator, gad, seen))
      })
      const stopped = yield* run.pipe(
        Effect.as(Option.none<string>()),
        Effect.catchTag("Stopped", (e) => Effect.succeed(Option.some(e.reason)))
      )
      const all = tally(homes)
      // An unknown 1696 count (the check stopped before it) is not 0: it cannot let "moved" through.
      const v = verdict(all, Option.isSome(stopped) || oldHolds === null, oldHolds ?? 0)
      const townsSum = Arr.reduce(holds, 0, (a, b) => a + b)
      LiveSample.report({
        switchcheck: "Wijdemeren (1696) into Hilversum (0402)",
        verdict: v,
        holds: Object.fromEntries(Arr.map(TOWNS, (town, i) => [town, holds[i] ?? null])),
        townsSum,
        oldHolds,
        townsComplete: oldHolds === null || oldHolds === 0 ? "not provable (1696 count unknown or 0)" : oldHolds === townsSum,
        ...all,
        ...Option.match(stopped, { onNone: () => ({}), onSome: (r) => ({ stopped: r }) })
      })
      assert.strictEqual(v, "moved", `${v}${Option.match(stopped, { onNone: () => "", onSome: (r) => ` (stopped: ${r})` })}: ${JSON.stringify(all)}`)
    }).pipe(Effect.provide(http)), (maxDraws + 7) * 5_000 + 30_000)
})
