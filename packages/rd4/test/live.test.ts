/**
 * Contract test against the real API: the proof behind the registry, and the
 * canary for upstream drift. Skipped unless `KLIKO_LIVE=1`.
 *
 * For every served municipality of every collector on Rd4's platform it picks
 * random addresses from PDOK at run time and asks the full stack (PDOK
 * locator, the Rd4 collectors) about them, and for Beekdaelen also addresses
 * in each of the three former municipalities (Nuth, Onderbanken, Schinnen;
 * Rd4 took over Schinnen from RWM on 1 January 2025). Every sampled home's
 * calendar is compared with Rd4's raw answer, read without the SDK.
 * Addresses are never written down or logged: only counts are, and Rd4's
 * codes for streams no rule covers.
 *
 * Rd4 allows 60 requests a minute; the test paces itself under that.
 *
 *   KLIKO_LIVE=1 bun run test
 *   KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=8 bun run test           # more addresses per municipality
 *   KLIKO_LIVE=1 KLIKO_LIVE_REPORT=/tmp/rd4.jsonl ...         # counts per municipality, one JSON line each
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Calendar, PickupType, PlainDate, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import { Pdok } from "@kliko/pdok"
import { LiveOutcome, LiveRefusal, LiveSample } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientError from "effect/http/HttpClientError"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import { collectors, Rd4, Registry, toCollector } from "../src/index.ts"

const http = FetchHttpClient.layer
const sdk = Rd4.layer.pipe(Layer.provide(http))

/** The full stack: PDOK routes, the three collectors on Rd4's platform answer. */
const stack = Calendar.layer(collectors).pipe(
  Layer.provide(ResponseCache.layerNone),
  Layer.provide(Pdok.layer().pipe(Layer.provide(http))),
  Layer.provideMerge(sdk),
  Layer.provideMerge(http)
)

/** What happened to one address, as a tag: errors are reduced to their tag, so a failure never prints the address. */
type Outcome =
  | "nextYear" // resolved at the expected collector; regular pickups after January next year
  | "thisYearOnly" // resolved; pickups, but none next calendar year
  | "noSchedule" // resolved; no regular pickups at the door (shared containers)
  | "elsewhere" // resolved at another collector
  | "missedPlain" // not found, no letter or addition
  | "missedSuffix" // not found or ambiguous, with a letter or addition
  | `failed:${string}` // anything else, by error tag, twice in a row

const NOT_REGULAR: ReadonlyArray<string> = ["TREE", "BRANCHES", "TEXTILE", "MOBILE_DROP_OFF", "BEST-tas"]

/** Codes no rule maps, seen and accepted as "check with your collector" (see VERIFICATION.md). None so far. */
const KNOWN_UNMAPPED: ReadonlyArray<string> = []

/**
 * Codes Kliko leaves out on purpose: pruning-waste rounds, collected only by appointment
 * (see VERIFICATION.md). The oracle's own list, not the SDK's rules.
 */
const BY_APPOINTMENT: ReadonlyArray<string> = ["pruning_waste"]

/** The oracle got a status other than a calendar (200) or a refusal (422): a 403 or 429 stops the run (`latch`). */
class OracleHttpError extends Schema.TaggedError<OracleHttpError>()("OracleHttpError", { status: Schema.Number }) {}

const RawCalendar = Schema.Struct({
  data: Schema.Struct({ items: Schema.Array(Schema.Array(Schema.Struct({ date: Schema.String, type: Schema.String }))) })
})

/**
 * What each Rd4 code is in Kliko, as the oracle reads Rd4's own descriptions (see README and
 * VERIFICATION.md): its own table, not the SDK's. A code not listed here stays under its own name,
 * as Kliko shows an unmapped code.
 */
const ORACLE_KEYS: Record<string, string> = {
  residual_waste: "GREY",
  gft: "GREEN",
  paper: "PAPER",
  pmd: "PACKAGES",
  christmas_trees: "TREE",
  textile: "TEXTILE",
  best_bag: "BEST-tas"
}

/**
 * The oracle: every day and stream Rd4 publishes for an address between two dates, as `date|stream`,
 * read straight from its API with nothing of the SDK's: the request is built from the address PDOK
 * gave (not Kliko's address id), and codes are named from `ORACLE_KEYS`. Kliko must show exactly
 * these, by-appointment rounds aside. A 422 for a year is a year not published: no days.
 */
const publishedDays = (input: Address.AddressInput, from: string, to: string) =>
  Effect.gen(function*() {
    const postCode = input.postCode.replace(/\s/g, "").toUpperCase()
    const extension = `${input.houseLetter ?? ""}${input.addition ?? ""}`
    const client = (yield* HttpClient.HttpClient).pipe(
      HttpClient.mapRequest(HttpClientRequest.setHeader("Accept", "application/json"))
    )
    const years = Arr.range(Number(from.slice(0, 4)), Number(to.slice(0, 4)))
    const lists = yield* Effect.forEach(years, (year) =>
      client.get("https://data.rd4.nl/api/v1/waste-calendar", {
        urlParams: {
          postal_code: `${postCode.slice(0, 4)} ${postCode.slice(4)}`,
          house_number: String(input.houseNumber),
          ...(extension === "" ? {} : { house_number_extension: extension }),
          year: String(year)
        }
      }).pipe(
        Effect.flatMap((response): Effect.Effect<ReadonlyArray<{ readonly date: string; readonly type: string }>, OracleHttpError | HttpClientError.HttpClientError | Schema.SchemaError> =>
          response.status === 422
            ? Effect.succeed([])
            : response.status !== 200
            ? Effect.fail(new OracleHttpError({ status: response.status }))
            : Effect.map(HttpClientResponse.schemaBodyJson(RawCalendar)(response), (body) => Arr.flatten(body.data.items))
        )
        // Over Rd4's limit (429) the oracle is never asked again: until 25 December 2026 it waited 20 seconds and asked
        // up to twice more. Now the home fails with `oracle HTTP 429`, which stops the run (`latch`).
      ))
    const kept = Arr.filter(Arr.flatten(lists), (e) => e.date >= from && e.date <= to && !Arr.contains(BY_APPOINTMENT, e.type))
    return Arr.dedupe(Arr.map(kept, (e) => `${e.date}|${ORACLE_KEYS[e.type] ?? e.type}`))
  })

const classify = (collectorId: string, sampled: LiveSample.Sampled, seen: Array<string>, fidelity: Array<string>, stopped: Array<ReadonlyArray<string>>) =>
  Effect.gen(function*() {
    const calendar = yield* Calendar.Calendar
    const today = yield* PlainDate.today()
    const at = yield* calendar.resolve(sampled.input)
    if (at.collector.id !== collectorId) return "elsewhere" satisfies Outcome
    const to = PlainDate.addDays(today, 400)
    const all = yield* calendar.pickups(at, { from: CoreTesting.lookBack(today), to })
    const pickups = Arr.filter(all, (p) => p.date >= today)
    // Every day and stream Rd4 publishes, and no other: compared with its raw API.
    const shown = Arr.dedupe(Arr.map(pickups, (p) => `${p.date}|${PickupType.key(p.type)}`))
    fidelity.push(CoreTesting.compareDays(yield* publishedDays(sampled.input, today, to), shown))
    seen.push(...Arr.map(Arr.filter(pickups, (p) => PickupType.PickupType.guards.Unknown(p.type)), (p) => PickupType.key(p.type)))
    // Only regular bins count: a tree round, the BEST-tas or an unknown stream is never proof of a collection.
    // The days just past count too: a home whose bins stopped then is "this year only", not a home without bins.
    const regular = Arr.filter(all, (p) =>
      !Arr.contains(NOT_REGULAR, PickupType.key(p.type)) && !PickupType.PickupType.guards.Unknown(p.type))
    // In December, next year must be published: a pickup after January. The rest of the year the
    // calendar must still run ahead (a pickup more than two weeks out).
    // A dated switch moves the bar to this collector's own window in the municipality (see `reach`).
    stopped.push(CoreTesting.stoppedTypes(regular, today, CoreTesting.windowAt(calendar.collectors, at)))
    return CoreTesting.calendarOf(regular, today, CoreTesting.windowAt(calendar.collectors, at)) satisfies Outcome
  }).pipe(
    Effect.catch((error): Effect.Effect<Outcome> => {
      // Our own fixed wording, never response content: safe to count.
      if (error._tag === "CollectorUnavailable") return Effect.succeed(LiveOutcome.failed(error) satisfies Outcome)
      if (error._tag === "OracleHttpError") return Effect.succeed(`failed:oracle HTTP ${error.status}` satisfies Outcome)
      const missed: Outcome = sampled.hasSuffix || error._tag === "AmbiguousAddress" ? "missedSuffix" : "missedPlain"
      const failed: Outcome = `failed:${error._tag}`
      return Effect.succeed(error._tag === "AddressNotFound" || error._tag === "AmbiguousAddress" ? missed : failed)
    })
  )

const count = (outcomes: ReadonlyArray<Outcome>, outcome: Outcome) => Arr.filter(outcomes, (o) => o === outcome).length

/** About five requests per address, and the PDOK draw; Rd4 allows 60 a minute, counted on its side. */
const PACE = "9 seconds"

/**
 * Set by Rd4's first HTTP 403 or 429 in this file, from the SDK or the oracle: nothing after it is asked
 * (`LiveRefusal`). Rd4 never answers either for one address: an unknown address, or a year not published, is a 422
 * with Rd4's own message (README, "The API"; the SDK accepts nothing but a 200 or that 422), and a 429 is its
 * per-minute limit (README: 60 a minute), so asking on only goes further over it. The SDK's own retries of one
 * request (README, "Timeouts and retries") are production behaviour and stay.
 * Also set once three lookups in a row fail on `network` or `timeout` (`LiveRefusal.UNREACHABLE_AFTER`): the rest of
 * the file is stopped as unreachable, an outage, instead of each test running to its limit.
 */
const latch = LiveRefusal.makeLatch("Rd4")

/** Asks about `samples` random addresses in an area, one at a time; returns counts only. */
const sample = (collectorId: string, area: LiveSample.Area, samples: number) =>
  Effect.gen(function*() {
    const seen: Array<string> = []
    const fidelity: Array<string> = []
    const stopped: Array<ReadonlyArray<string>> = []
    const sampled = yield* LiveSample.randomAddresses(area, samples)
    // After a 403 or 429, or once unreachable, a home is neither asked again nor followed by others: each later one is stopped, unasked.
    const retried = yield* Effect.forEach(sampled, (s) =>
      latch.ask(classify(collectorId, s, seen, fidelity, stopped)).pipe(
        Effect.tap(() => latch.halted() ? Effect.void : Effect.sleep(PACE))
      ))
    const outcomes = CoreTesting.outcomesOf(retried)
    return {
      tried: outcomes.length,
      withSuffix: Arr.filter(sampled, (x) => x.hasSuffix).length,
      nextYear: count(outcomes, "nextYear"),
      thisYearOnly: count(outcomes, "thisYearOnly"),
      stoppedTypes: CoreTesting.countStopped(stopped),
      noSchedule: count(outcomes, "noSchedule"),
      elsewhere: count(outcomes, "elsewhere"),
      missedPlain: count(outcomes, "missedPlain"),
      missedSuffix: count(outcomes, "missedSuffix"),
      failed: Arr.filter(outcomes, (o) => o.startsWith("failed:")),
      flaky: CoreTesting.flakyOf(retried),
      unknownTypes: Arr.dedupe(seen),
      sameDaysAsPublished: Arr.filter(fidelity, (f) => f === "same").length,
      differentDays: Arr.filter(fidelity, (f) => f !== "same")
    }
  })

const timeoutFor = (samples: number) => 120_000 + samples * 20_000
const SAMPLES = Number(process.env["KLIKO_LIVE_SAMPLES"] ?? "4")

/** Counts only: one JSON line per municipality, for VERIFICATION.md and the nightly summary. */
const report = (line: Record<string, unknown>) =>
  LiveSample.report({ entry: "rd4", ...line })

type Tally = Effect.Success<ReturnType<typeof sample>>

const proven = (tally: Tally) => {
  assert.deepStrictEqual(tally.failed, [], "no lookup failed")
  assert.deepStrictEqual(tally.differentDays, [], "Kliko shows exactly the days and streams Rd4 publishes, each under the stream Rd4 describes")
  assert.strictEqual(tally.elsewhere, 0, "no address resolves at another collector")
  assert.isAbove(tally.nextYear, 0, "random addresses here resolve with next year's pickups")
  assert.strictEqual(tally.thisYearOnly, 0, "no address has pickups this year but none next year")
  // An unmapped code is "check with your collector": a new one must be looked at, not passed quietly.
  assert.deepStrictEqual(Arr.difference(tally.unknownTypes, KNOWN_UNMAPPED), [], "every code Rd4 lists is mapped or known")
}

const served = Arr.flatMap(Registry.entries, (entry) => Arr.map(entry.served, (municipality) => ({ collector: entry.id, municipality })))

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: every served municipality", () => {
  it.live.each(served)("$collector: $municipality.name", ({ collector, municipality }) =>
    Effect.gen(function*() {
      const tally = yield* sample(collector, { code: municipality.code }, yield* LiveSample.samplesWanted)
      report({ code: municipality.code, ...tally })
      proven(tally)
    }).pipe(Effect.provide(stack)), timeoutFor(SAMPLES))
})

/** Beekdaelen's former municipalities, by their main town: Rd4 took over Schinnen from RWM in 2025. */
const FORMER = [
  { name: "Nuth", town: "Nuth" },
  { name: "Onderbanken", town: "Schinveld" },
  { name: "Schinnen", town: "Schinnen" }
]

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: Beekdaelen's former municipalities", () => {
  it.live.each(FORMER)("Beekdaelen, former $name ($town)", ({ name, town }) =>
    Effect.gen(function*() {
      const tally = yield* sample("rd4", LiveSample.inTown("1954", town), yield* LiveSample.samplesWanted)
      report({ code: "1954", stratum: `former ${name}`, ...tally })
      proven(tally)
    }).pipe(Effect.provide(stack)), timeoutFor(SAMPLES))
})

/** Neighbours served by RWM (on Opzet): Rd4's API must not answer for them. */
const NEIGHBOURS = [{ code: "0888", name: "Beek" }, { code: "1883", name: "Sittard-Geleen" }]

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: neighbours never reach Rd4", () => {
  it.live.each(NEIGHBOURS)("$name is not Rd4's", ({ code }) =>
    Effect.gen(function*() {
      const [rd4] = Registry.entries
      const collector = toCollector(rd4, yield* Rd4)
      const outcomes = yield* Effect.forEach(Arr.makeBy(4, () => code), (c) =>
        LiveSample.someAddress({ code: c }).pipe(
          Effect.flatMap((s) => Effect.orDie(Address.toQuery(s.input))),
          // Guarded: Rd4's 403 or 429 stops the file (`latch`), a stopped lookup asks nothing.
          Effect.flatMap((query) =>
            latch.guard(collector.findAddresses(query).pipe(
              // Reduced to a tag first: a surprise success would otherwise print the address.
              Effect.map(() => "found"),
              Effect.catch((error) => Effect.succeed(error._tag === "CollectorUnavailable" ? LiveOutcome.failed(error) : error._tag))
            ))),
          // An ordinary PDOK draw failure (no address after its tries) is the neighbour's outcome, as before 25 December
          // 2026. PDOK refusing a draw (403, 429) fails the test: never counted as a neighbour's answer.
          Effect.catchIf((error) => !LiveSample.isRefused(error), (error) =>
            Effect.succeed(typeof error === "object" && error !== null && "_tag" in error ? String(error._tag) : "error")),
          Effect.tap(() => latch.halted() ? Effect.void : Effect.sleep("2 seconds"))
        ))
      assert.notInclude(outcomes, "found")
      // A refused or stopped lookup is no neighbour's answer: until 25 December 2026 it passed here.
      assert.deepStrictEqual(outcomes.filter(LiveRefusal.isRefusal), [], "Rd4 refused no neighbour lookup")
    }).pipe(Effect.provide(Layer.merge(sdk, http))), 90_000)
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: Rd4's own answers", () => {
  const collector = Effect.map(Effect.service(Rd4), (api) => toCollector(Registry.entries[0], api))

  it.live("a house number that does not exist, and a unit that does not exist, are AddressNotFound", () =>
    Effect.gen(function*() {
      const sampled = yield* LiveSample.someAddress({ code: "0917" }) // Heerlen
      const c = yield* collector
      // No real address has the number 99999 or the addition ZZ9: Rd4 must not answer for either.
      const outcomes = yield* Effect.forEach([{ houseNumber: "99999" }, { houseNumber: sampled.input.houseNumber, addition: "ZZ9" }], (input) =>
        Effect.orDie(Address.toQuery({ postCode: sampled.input.postCode, ...input })).pipe(
          Effect.flatMap((query) =>
            latch.guard(c.findAddresses(query).pipe(
              Effect.map(() => "found"),
              Effect.catch((e) => Effect.succeed(e._tag === "CollectorUnavailable" ? LiveOutcome.failed(e) : e._tag))
            )))
        ))
      assert.deepStrictEqual(outcomes, ["AddressNotFound", "AddressNotFound"])
    }).pipe(Effect.provide(Layer.merge(sdk, http))), 30_000)

  it.live("a year Rd4 has not published is refused with its own message, not an error", () =>
    Effect.gen(function*() {
      // After Rd4 refused a request in this file, nothing more is asked.
      if (latch.halted()) return assert.fail(latch.stopped())
      const api = yield* Rd4
      const today = yield* PlainDate.today()
      // Find a home first, then ask three years ahead: no calendar is published that far.
      const sampled = yield* LiveSample.randomAddress({ code: "0917" }).pipe(
        Effect.flatMap(Effect.fromOption),
        Effect.flatMap((s) => Effect.orDie(Address.toQuery(s.input))),
        Effect.flatMap(api.findAddresses),
        // Never drawn again after PDOK refused a draw (403, 429), nor after Rd4 did: the test fails with it.
        Effect.retry({
          times: 5,
          while: (error) =>
            !LiveSample.isRefused(error) && !(error._tag === "UpstreamHttpError" && (error.status === 403 || error.status === 429))
        })
      )
      const year = PlainDate.toParts(today).year + 3
      const far = yield* api.calendar({
        addressId: sampled.id,
        from: PlainDate.PlainDate.make(`${year}-01-01`),
        to: PlainDate.PlainDate.make(`${year}-12-31`)
      })
      assert.deepStrictEqual(far, [])
    }).pipe(Effect.provide(Layer.merge(sdk, http))), 60_000)
})
