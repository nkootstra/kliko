/**
 * Contract test against the real portals: the proof behind the registry, and
 * the canary for upstream drift. Skipped unless `KLIKO_LIVE=1`.
 *
 * For every municipality in the registry, served or left out until its live
 * test admits it, it picks random addresses from PDOK at run time and asks the
 * full stack (PDOK locator, the Kliko Groep collectors) about them. A
 * municipality left out is asked through the same stack with its entry
 * promoted to served, so the test proves exactly what serving it would show;
 * it is compared with the oracle every night but judged for admission only
 * once it is served. Both are served as `unlisted` (the owner's decision of
 * 20 December 2026): a real address Kliko Groep does not know must be
 * `NotListed` (its 412 confirmed again 30 seconds later), a unit `NotListed`
 * with the unit reason, and a known address with no day one collection Kliko
 * cannot date (`no_days_published`), the oracle agreeing.
 *
 * Every sampled home's calendar is compared with Kliko Groep's own answer for
 * it, read by this file's own oracle: a request built from PDOK's address (not
 * Kliko's id), its own reading of the JSON, its own stream table and its own
 * reading of how far a calendar runs, sharing no code with the SDK (as
 * Straatbeeld's oracle is built). It reads the same route, so it proves Kliko
 * shows what Kliko Groep answers. There is no second public source to compare
 * with: the residents' portal's own
 * calendar file link (`MyKliko/wasteCalendarICS/…`) answered 412 for a home
 * the calendar route knew (December 2026), and the portal's own calendar
 * needs a login, which Kliko does not use.
 *
 * Units: the route takes one house-number segment, and how Kliko Groep reads
 * a letter or addition written into it is undocumented (December 2026: a
 * lettered number sometimes known where the bare number is not, a number with
 * its addition after a dash sometimes with other days). So Kliko never
 * answers a unit with a letter or addition (see `findAddresses`), and the
 * units stratum checks that every sampled unit is `NotListed` with the unit
 * reason, asking the portal nothing for it, and reports the share of units.
 *
 * An outage alarm (`outage.ts`): Kliko Groep's "unknown address" answer is the
 * same for a wrong client id, so a changed id would look like every home being
 * unknown. More than half of at least four plain addresses unknown fails the
 * run, in both municipalities.
 *
 * Addresses and responses are never written down or logged: only counts are,
 * and the codes of streams no rule covers.
 *
 * Kliko Groep publishes no rate limit; the test keeps to about one request a second.
 *
 *   KLIKO_LIVE=1 bun run test
 *   KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=30 bun run test          # more addresses per municipality
 *   KLIKO_LIVE=1 KLIKO_LIVE_REPORT=/tmp/kg.jsonl ...          # counts per municipality, one JSON line each
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Calendar, PickupType, PlainDate, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import { Pdok } from "@kliko/pdok"
import { LiveSample } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { KlikoGroep, Registry, toCollector } from "../src/index.ts"
import { outage } from "./outage.ts"

const http = FetchHttpClient.layer

/** PDOK addresses without a letter or addition. */
const PLAIN = "*:* -huisletter:[* TO *] -huisnummertoevoeging:[* TO *]"
const sdk = KlikoGroep.layer.pipe(Layer.provide(Pdok.layerRegister()), Layer.provide(http))

/** Every entry with its left-out municipalities served: what serving them would show. */
const candidates = Effect.map(Effect.service(KlikoGroep), (api) =>
  Arr.map(Registry.entries, (entry) =>
    toCollector({
      ...entry,
      served: [...entry.served, ...Arr.map(entry.excluded, (x) => x.municipality)],
      excluded: []
    }, api)))

/** The full stack: PDOK routes, the Kliko Groep collectors (left-out ones promoted) answer. */
const stack = Calendar.layer(candidates).pipe(
  Layer.provide(ResponseCache.layerNone),
  Layer.provide(Pdok.layer().pipe(Layer.provide(http))),
  Layer.provideMerge(sdk),
  Layer.provideMerge(http)
)

/** What happened to one address, as a tag: errors are reduced to their tag, so a failure never prints the address. */
type Outcome =
  | "nextYear" // resolved at the expected collector; regular pickups after January next year
  | "thisYearOnly" // resolved; pickups, but none next calendar year
  | "noSchedule" // resolved; no regular pickup in the window
  | "noDays" // resolved; Kliko Groep lists no day for it (Kliko: one collection it cannot date), and the oracle agrees
  | "elsewhere" // resolved at another collector
  | "missed" // a plain address Kliko answers NotListed, and Kliko Groep does not know either, asked again after 30 s
  | "missedFlipped" // a plain address Kliko Groep did not know, then knew 30 s later: its 412 is not a stable "unknown"
  | "notFoundReal" // a plain address PDOK sampled that Kliko answers "not found": it should be NotListed or found
  | "unitRefused" // a unit with a letter or addition, NotListed with the unit reason (Kliko never answers one)
  | "unitNotFound" // a unit PDOK sampled that Kliko answers "not found" or NotListed with another reason
  | "oracleFindsKlikoMisses" // a plain address Kliko does not find, but Kliko Groep has a calendar for
  | `failed:${string}` // anything else, by error tag, twice in a row
  | `flaky:${string}` // failed once, then answered: reported, not failing

/** Stream codes no rule maps, seen and accepted as "check with your collector". None so far. */
const KNOWN_UNMAPPED: ReadonlyArray<string> = []

/** Kliko Groep's stream codes as Kliko names them: the oracle's own table, not the SDK's. Case matters. */
const ORACLE_KEYS: Record<string, Record<string, string>> = {
  "klikogroep-oude-ijsselstreek": { rest: "GREY", "gft+e": "GREEN", pbd: "PACKAGES", papier: "PAPER" },
  "klikogroep-maassluis": { GFT: "GREEN", PMD: "PACKAGES", OPK: "PAPER", Rest: "GREY" }
}

/** The oracle's own copy of each portal's host and client id. */
const ORACLE_PORTALS: Record<string, { readonly host: string; readonly id: string }> = {
  "klikogroep-oude-ijsselstreek": { host: "https://cp-oudeijsselstreek.klikocontainermanager.com", id: "454" },
  "klikogroep-maassluis": { host: "https://cp-maassluis.klikocontainermanager.com", id: "505" }
}

const USER_AGENT = "kliko-klikogroep-live-test (+https://github.com/nkootstra/kliko)"

/** The oracle could not read Kliko Groep: says what, never the response. */
class OracleError extends Schema.TaggedError<OracleError>()("OracleError", { what: Schema.String }) {}

/**
 * The oracle: Kliko Groep's answer for an address as `date|type`, every day it lists, or `null` for its 412
 * "unknown" answer. Built from PDOK's address; `number` is written as given (`12`, or `12A` for a unit).
 */
const oracleDays = (collectorId: string, postCode: string, number: string) =>
  Effect.gen(function*() {
    const portal = ORACLE_PORTALS[collectorId]
    if (portal === undefined) return yield* new OracleError({ what: "no portal" })
    const client = (yield* HttpClient.HttpClient).pipe(
      HttpClient.transformResponse(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }))
    )
    const url = `${portal.host}/MyKliko/wasteCalendarJSON/${portal.id}/${postCode.replace(/\s/g, "").toUpperCase()}/${encodeURIComponent(number)}`
    const response = yield* client.execute(HttpClientRequest.get(url).pipe(
      HttpClientRequest.setHeaders({ "User-Agent": USER_AGENT, Accept: "application/json" })
    ))
    const body: unknown = yield* response.json.pipe(Effect.mapError(() => new OracleError({ what: `HTTP ${response.status}, not JSON` })))
    if (response.status === 412) {
      const refusal = body as Record<string, unknown>
      return refusal["error"] === "invalidValue" && refusal["attribute"] === "jsonInput" ? null : yield* new OracleError({ what: "another 412" })
    }
    if (response.status !== 200) return yield* new OracleError({ what: `HTTP ${response.status}` })
    const calendar = (body as Record<string, unknown>)["calendar"]
    if (Array.isArray(calendar)) return calendar.length === 0 ? [] : yield* new OracleError({ what: "calendar is a non-empty list" })
    if (typeof calendar !== "object" || calendar === null) return yield* new OracleError({ what: "no calendar" })
    const keys = ORACLE_KEYS[collectorId] ?? {}
    const days: Array<string> = []
    for (const [date, streams] of Object.entries(calendar)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return yield* new OracleError({ what: "a day is not a date" })
      for (const code of Object.keys(streams as object)) days.push(`${date}|${keys[code] ?? code}`)
    }
    return days.sort()
  }).pipe(Effect.catchTags({
    HttpClientError: (e) => Effect.fail(new OracleError({ what: `request ${e.reason._tag}` }))
  }))

/** The oracle's own reading of how far a calendar runs: to 31 December of the last year it lists a December day in. */
const oracleEnd = (days: ReadonlyArray<string>): string => {
  const decembers = days.filter((d) => d.slice(5, 7) === "12").map((d) => d.slice(0, 4)).sort()
  const year = decembers[decembers.length - 1]
  return year === undefined ? "9999-12-31" : `${year}-12-31`
}

interface Tallies {
  readonly seen: Array<string>
  readonly fidelity: Array<string>
  readonly lastDays: Array<string>
  /** For each home: the kerbside types that stop while another goes on (`CoreTesting.stoppedTypes`). */
  readonly stopped: Array<ReadonlyArray<string>>
}

const classify = (collectorId: string, sampled: LiveSample.Sampled, tallies: Tallies) =>
  Effect.gen(function*() {
    const calendar = yield* Calendar.Calendar
    const today = yield* PlainDate.today()
    const { postCode, houseNumber } = sampled.input
    const resolved = yield* Effect.result(calendar.resolve(sampled.input))
    if (resolved._tag === "Failure") {
      const error = resolved.failure
      if (error._tag !== "AddressNotFound" && error._tag !== "NotListed") return yield* Effect.fail(error)
      // Kliko never answers a unit (see `findAddresses`), and asks the portal nothing for it.
      if (sampled.hasSuffix) {
        const entry = Arr.findFirst(Registry.entries, (e) => e.id === collectorId)
        return (error._tag === "NotListed" && Option.exists(entry, (e) => Arr.some(e.unlisted, (u) => u.unitReason === error.reason)) ? "unitRefused" : "unitNotFound") satisfies Outcome
      }
      const site = yield* oracleDays(collectorId, postCode, String(houseNumber))
      if (site !== null) return "oracleFindsKlikoMisses" satisfies Outcome
      if (error._tag === "AddressNotFound") return "notFoundReal" satisfies Outcome
      // Kliko Groep's 412 is read as "not found" only if it holds: ask once more after 30 seconds.
      yield* Effect.sleep(RECHECK)
      const again = yield* oracleDays(collectorId, postCode, String(houseNumber))
      return (again === null ? "missed" : "missedFlipped") satisfies Outcome
    }
    const at = resolved.success
    if (at.collector.id !== collectorId) return "elsewhere" satisfies Outcome
    if (sampled.hasSuffix) return yield* new OracleError({ what: "Kliko answered a unit" })
    const to = PlainDate.addDays(today, 400)
    const pickups = yield* calendar.pickups(at, { from: today, to })
    const noDaysPublished = Arr.some(yield* calendar.unresolved(at, { from: today, to }), (u) => u.reason === "no_days_published")
    const site = yield* oracleDays(collectorId, postCode, String(houseNumber))
    if (site === null) return yield* new OracleError({ what: "Kliko Groep does not know an address Kliko found" })
    if (noDaysPublished) {
      if (site.length !== 0) return yield* new OracleError({ what: "Kliko says no days are published, but Kliko Groep lists days" })
      return pickups.length === 0 ? "noDays" satisfies Outcome : yield* new OracleError({ what: "pickups beside no_days_published" })
    }
    const shown = Arr.dedupe(Arr.map(pickups, (p) => `${p.date}|${PickupType.key(p.type)}`))
    const end = oracleEnd(site)
    const expected = site.filter((d) => d.slice(0, 10) >= today && d.slice(0, 10) <= to && d.slice(0, 10) <= end)
    tallies.fidelity.push(CoreTesting.compareDays(expected, shown))
    tallies.seen.push(...Arr.map(Arr.filter(pickups, (p) => PickupType.PickupType.guards.Unknown(p.type)), (p) => PickupType.key(p.type)))
    const regular = Arr.filter(pickups, (p) => !PickupType.PickupType.guards.Unknown(p.type))
    if (regular.length === 0) return "noSchedule" satisfies Outcome
    tallies.lastDays.push(regular[regular.length - 1]?.date ?? "")
    const reach = CoreTesting.reach(today, CoreTesting.windowAt(calendar.collectors, at))
    tallies.stopped.push(CoreTesting.stoppedTypes(regular, today, CoreTesting.windowAt(calendar.collectors, at)))
    return (Arr.some(regular, (p) => p.date > reach) ? "nextYear" : "thisYearOnly") satisfies Outcome
  }).pipe(
    Effect.catch((error): Effect.Effect<Outcome> =>
      Effect.succeed(
        // Our own fixed wording, never response content: safe to count.
        error._tag === "CollectorUnavailable"
          ? `failed:${error.detail}` satisfies Outcome
          : error._tag === "OracleError"
          ? `failed:oracle ${error.what}` satisfies Outcome
          : `failed:${error._tag}` satisfies Outcome
      ))
  )

const count = (outcomes: ReadonlyArray<Outcome>, outcome: Outcome) => Arr.filter(outcomes, (o) => o === outcome).length

/** How long before an address Kliko Groep did not know is asked again. */
const RECHECK = "30 seconds"

/** Up to two requests to Kliko Groep per address (three for one it does not know) (lookup, oracle; the calendar reads the lookup's), a second apart at least. */
const PACE = "2 seconds"

/** Asks about `samples` random addresses in an area, one at a time; returns counts only. */
const sample = (collectorId: string, area: LiveSample.Area, samples: number) =>
  Effect.gen(function*() {
    const tallies: Tallies = { seen: [], fidelity: [], lastDays: [], stopped: [] }
    const sampled = yield* LiveSample.randomAddresses(area, samples)
    const outcomes = yield* Effect.forEach(sampled, (s) =>
      CoreTesting.retryFailedOnce(classify(collectorId, s, tallies)).pipe(Effect.tap(() => Effect.sleep(PACE))))
    const lastDays = Arr.sort(Arr.filter(tallies.lastDays, (d) => d !== ""), (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0))
    const plain = Arr.filter(Arr.zip(sampled, outcomes), ([s]) => !s.hasSuffix)
    return {
      tried: outcomes.length,
      withSuffix: Arr.filter(sampled, (x) => x.hasSuffix).length,
      plainTried: plain.length,
      nextYear: count(outcomes, "nextYear"),
      thisYearOnly: count(outcomes, "thisYearOnly"),
      stoppedTypes: CoreTesting.countStopped(tallies.stopped),
      noSchedule: count(outcomes, "noSchedule"),
      noDays: count(outcomes, "noDays"),
      elsewhere: count(outcomes, "elsewhere"),
      missed: count(outcomes, "missed"),
      missedPlain: Arr.filter(plain, ([, o]) => o === "missed").length,
      missedFlipped: count(outcomes, "missedFlipped"),
      notFoundReal: count(outcomes, "notFoundReal"),
      unitRefused: count(outcomes, "unitRefused"),
      unitNotFound: count(outcomes, "unitNotFound"),
      oracleFindsKlikoMisses: count(outcomes, "oracleFindsKlikoMisses"),
      failed: Arr.filter(outcomes, (o) => o.startsWith("failed:")),
      flaky: Arr.filter(outcomes, (o) => o.startsWith("flaky:")),
      unknownTypes: Arr.dedupe(tallies.seen),
      lastDayRange: lastDays.length === 0 ? [] : [lastDays[0], lastDays[lastDays.length - 1]],
      sameDaysAsKlikoGroep: Arr.filter(tallies.fidelity, (f) => f === "same").length,
      differentDays: Arr.filter(tallies.fidelity, (f) => f !== "same")
    }
  })

const timeoutFor = (samples: number) => 120_000 + samples * 40_000
const SAMPLES = Number(process.env["KLIKO_LIVE_SAMPLES"] ?? "4")

/** Counts only: one JSON line per municipality and stratum, for VERIFICATION.md and the nightly summary. */
const report = (line: Record<string, unknown>) => LiveSample.report({ entry: "klikogroep", ...line })

type Tally = Effect.Success<ReturnType<typeof sample>>

/** What every sample must show: nothing failed, Kliko Groep's days exactly, nothing Kliko Groep knows and Kliko misses. */
const faithful = (tally: Tally) => {
  assert.deepStrictEqual(tally.failed, [], "no lookup failed")
  assert.deepStrictEqual(tally.differentDays, [], "Kliko shows exactly the days and streams Kliko Groep lists")
  assert.strictEqual(tally.oracleFindsKlikoMisses, 0, "no plain address Kliko Groep has a calendar for is 'not found' in Kliko")
  assert.strictEqual(tally.elsewhere, 0, "no address resolves at another collector")
  assert.strictEqual(tally.missedFlipped, 0, "Kliko Groep's 'unknown' holds: no address it did not know was known 30 seconds later")
  assert.strictEqual(tally.notFoundReal, 0, "every real plain address is found or NotListed, never 'not found'")
  assert.strictEqual(tally.unitNotFound, 0, "every real unit is NotListed with the unit reason")
  // An unmapped stream is "check with your collector": a new one must be looked at, not passed quietly.
  assert.deepStrictEqual(Arr.difference(tally.unknownTypes, KNOWN_UNMAPPED), [], "every stream Kliko Groep dates is mapped or known")
}

/** The admission rules for a served municipality, beyond `faithful`: on the first sample and on a recheck alike. */
const admitted = (tally: Tally, unlisted: boolean) => {
  assert.strictEqual(tally.missed, unlisted ? tally.missed : 0, "every real plain address resolves, unless the municipality is unlisted")
  assert.strictEqual(tally.thisYearOnly, 0, "no address has pickups this year but none next year")
  // A known address with no day is "check with your collector" (no_days_published, the owner's decision of
  // 20 December 2026), counted apart; one with neither days nor that note is a failure.
  assert.strictEqual(tally.noSchedule, 0, "every resolved address has days, or no_days_published")
}

const listed = Arr.flatMap(Registry.entries, (entry) =>
  Arr.map([...entry.served, ...Arr.map(entry.excluded, (x) => x.municipality)], (municipality) => ({
    collector: entry.id,
    municipality,
    served: Arr.some(entry.served, (m) => m.code === municipality.code),
    unlisted: Arr.some(entry.unlisted, (u) => u.municipality.code === municipality.code)
  })))

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: every municipality in the registry", () => {
  it.live.each(listed)("$collector: $municipality.name", ({ collector, municipality, served, unlisted }) =>
    Effect.gen(function*() {
      const area = { code: municipality.code, filter: PLAIN }
      const samples = yield* LiveSample.samplesWanted
      const tally = yield* sample(collector, area, samples)
      report({ code: municipality.code, served, ...tally })
      faithful(tally)
      assert.isFalse(outage(tally), "outage: Kliko Groep does not know more than half of the sampled homes (a changed client id or an outage)")
      // Left out until admitted: compared, not judged for admission.
      if (!served) return
      admitted(tally, unlisted)
      // A few nightly homes can all lack days by luck (a quarter of Maassluis's homes have none): recheck at 30,
      // judged by every rule again.
      const judged = tally.nextYear === 0 && samples < 30 ? yield* sample(collector, area, 30) : tally
      if (judged !== tally) {
        report({ code: municipality.code, served, stratum: "recheck", ...judged })
        faithful(judged)
        assert.isFalse(outage(judged), "outage: Kliko Groep does not know more than half of the sampled homes (a changed client id or an outage)")
        admitted(judged, unlisted)
      }
      assert.isAbove(judged.nextYear, 0, "random addresses here resolve with next year's pickups")
    }).pipe(Effect.provide(stack)), timeoutFor(SAMPLES + 30))
})

/** Units with a letter or addition: never answered, NotListed with the unit reason. */
describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: units with a letter or addition", () => {
  it.live.each(listed)("$collector: $municipality.name, units", ({ collector, municipality }) =>
    Effect.gen(function*() {
      const area = { code: municipality.code, filter: "(huisletter:[* TO *] OR huisnummertoevoeging:[* TO *])" }
      const tally = yield* sample(collector, area, yield* LiveSample.samplesWanted)
      // How many residents a unit answer reaches: PDOK's counts of units and of all addresses, counts only.
      const units = yield* LiveSample.available(area)
      const addresses = yield* LiveSample.available({ code: municipality.code })
      report({ code: municipality.code, stratum: "units", units, addresses, ...tally })
      faithful(tally)
      assert.strictEqual(tally.unitRefused, tally.tried, "every unit with a letter or addition is NotListed with the unit reason")
    }).pipe(Effect.provide(stack)), timeoutFor(SAMPLES))
})

/** Neighbours each portal must not know: Doetinchem and Aalten for Oude IJsselstreek, Vlaardingen and Westland for Maassluis. */
const NEIGHBOURS = [
  { collector: "klikogroep-oude-ijsselstreek", code: "0222", name: "Doetinchem" },
  { collector: "klikogroep-oude-ijsselstreek", code: "0197", name: "Aalten" },
  { collector: "klikogroep-maassluis", code: "0622", name: "Vlaardingen" },
  { collector: "klikogroep-maassluis", code: "1783", name: "Westland" }
]

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: neighbours are never a portal's", () => {
  it.live.each(NEIGHBOURS)("$name is not $collector's", ({ collector, code }) =>
    Effect.gen(function*() {
      const outcomes = yield* Effect.forEach(Arr.makeBy(4, () => code), (c) =>
        LiveSample.someAddress({ code: c, filter: PLAIN }).pipe(
          Effect.flatMap((s) => oracleDays(collector, s.input.postCode, String(s.input.houseNumber))),
          // Reduced to a word first: a surprise calendar would otherwise print days.
          Effect.map((days) => (days === null ? "none" : "calendar")),
          // PDOK refusing a draw (403, 429) fails the test as itself: never counted as a neighbour's answer.
          Effect.catchIf((error) => !LiveSample.isRefused(error), (error) => Effect.succeed(`failed:${error._tag}`)),
          Effect.tap(() => Effect.sleep("2 seconds"))
        ))
      report({ code, stratum: "neighbour", collector, none: Arr.filter(outcomes, (o) => o === "none").length, tried: outcomes.length })
      assert.deepStrictEqual(outcomes, ["none", "none", "none", "none"])
    }).pipe(Effect.provide(http)), 90_000)
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: Kliko Groep's own answers", () => {
  it.live("a house number the register does not list is AddressNotFound, and the portal's 412 is its exact unknown answer", () =>
    Effect.gen(function*() {
      const entry = Option.getOrThrow(Arr.findFirst(Registry.entries, (e) => e.id === "klikogroep-oude-ijsselstreek"))
      const promoted = toCollector(entry, yield* KlikoGroep)
      const sampled = yield* LiveSample.someAddress({ code: "1509" })
      const kliko = yield* Effect.orDie(Address.toQuery({ postCode: sampled.input.postCode, houseNumber: "99999" })).pipe(
        Effect.flatMap(promoted.findAddresses),
        Effect.map(() => "found"),
        Effect.catch((e) => Effect.succeed(e._tag))
      )
      assert.strictEqual(kliko, "AddressNotFound")
      const site = yield* oracleDays(entry.id, sampled.input.postCode, "99999")
      assert.isNull(site)
    }).pipe(Effect.provide(Layer.merge(sdk, http))), 30_000)
})
