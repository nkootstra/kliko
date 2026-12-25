/**
 * The Kliko Groep live test's sampling, apart from `live.test.ts` so its stop per portal host can be tested offline
 * (`hostLatch.test.ts`): the oracle, each home's classification, and `sample`, which asks every home through its
 * host's latch (`latchOf`). Fixed words and counts only, never an address or a response.
 */
import { Calendar, PickupType, PlainDate, Testing as CoreTesting } from "@kliko/core"
import { LiveOutcome, LiveRefusal, LiveSample } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { Registry } from "../src/index.ts"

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

/** Stream codes no rule maps, seen and accepted as "check with your collector". None so far. */
export const KNOWN_UNMAPPED: ReadonlyArray<string> = []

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
export class OracleError extends Schema.TaggedError<OracleError>()("OracleError", { what: Schema.String }) {}

/**
 * The oracle: Kliko Groep's answer for an address as `date|type`, every day it lists, or `null` for its 412
 * "unknown" answer. Built from PDOK's address; `number` is written as given (`12`, or `12A` for a unit).
 */
export const oracleDays = (collectorId: string, postCode: string, number: string) =>
  Effect.gen(function*() {
    const portal = ORACLE_PORTALS[collectorId]
    if (portal === undefined) return yield* new OracleError({ what: "no portal" })
    const client = (yield* HttpClient.HttpClient).pipe(
      HttpClient.transformResponse(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }))
    )
    const url = `${portal.host}/MyKliko/wasteCalendarJSON/${portal.id}/${postCode.replace(/\s/g, "").toUpperCase()}/${encodeURIComponent(number)}`
    // Limited to 30 s, body included; a transport failure, a timeout or a 403 or 429 in the words the host's latch and
    // the nightly summary read (`LiveOutcome.oracle`: `refused: oracle: HTTP 403`), never as the oracle's own answer.
    const response = yield* LiveOutcome.oracle(Effect.flatMap(
      client.execute(HttpClientRequest.get(url).pipe(HttpClientRequest.setHeaders({ "User-Agent": USER_AGENT, Accept: "application/json" }))).pipe(
        Effect.flatMap(HttpClientResponse.filterStatus((status) => status !== 403 && status !== 429))
      ),
      (r) => Effect.map(r.text, (text) => ({ status: r.status, text }))
    ))
    const body: unknown = yield* Effect.try({ try: () => JSON.parse(response.text), catch: () => new OracleError({ what: `HTTP ${response.status}, not JSON` }) })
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
  })

/**
 * One oracle lookup as a word: `unknown` (Kliko Groep's exact 412, named as the caller wants), `calendar`, or its
 * failure in the words the host's latch reads. A day is never printed.
 */
export const oracleWord = <R>(lookup: Effect.Effect<ReadonlyArray<string> | null, OracleError | LiveOutcome.OracleFailure, R>, unknown: string) =>
  lookup.pipe(
    Effect.map((days) => (days === null ? unknown : "calendar")),
    Effect.catch((e) => Effect.succeed(e._tag === "OracleFailure" ? e.outcome : `failed:oracle ${e.what}`))
  )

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
        // Our own fixed wording, never response content: safe to count. A collector's failure as `failed:<reason>: <detail>`
        // and the oracle's as `LiveOutcome.oracle` words it, so the host's latch reads a refusal and an unreachable host.
        error._tag === "CollectorUnavailable"
          ? LiveOutcome.failed(error) satisfies Outcome
          : error._tag === "OracleFailure"
          ? error.outcome satisfies Outcome
          : error._tag === "OracleError"
          ? `failed:oracle ${error.what}` satisfies Outcome
          : `failed:${error._tag}` satisfies Outcome
      ))
  )

const count = (outcomes: ReadonlyArray<Outcome>, outcome: Outcome) => Arr.filter(outcomes, (o) => o === outcome).length

/** How long before an address Kliko Groep did not know is asked again. */
export const RECHECK = "30 seconds"

/** Up to two requests to Kliko Groep per address (three for one it does not know) (lookup, oracle; the calendar reads the lookup's), a second apart at least. */
export const PACE = "2 seconds"

/**
 * One latch per portal host (`LiveRefusal`): the first 403 or 429 from a portal, or three homes in a row it could not
 * be reached for (a timeout or a connection failure, the SDK's or the oracle's), stops that host for the rest of the
 * file; the other portal keeps all its homes. An ordinary answer resets the count: a calendar, an empty one, and Kliko
 * Groep's exact 412 for an address it does not know (`NotListed` in Kliko, `null` in the oracle). Another status or a
 * body the oracle cannot read is an answer too. Kliko Groep has never answered 403 or 429 (VERIFICATION.md: "No 401,
 * 403, 429 or block page was seen"), so either is a refusal of the whole host, never one address's answer.
 */
const hostLatches = LiveRefusal.makeLatches((host) => `Kliko Groep at ${new URL(host).hostname}`)

/** The latch of a collector's portal host (`Registry`'s `portal.host`). */
export const latchOf = (collectorId: string): LiveRefusal.Latch =>
  hostLatches(Registry.entries.find((e) => e.id === collectorId)?.portal.host ?? collectorId)

/** The lookups among `outcomes` that failed (`failed:…`), as a report line's `failed` lists them for the nightly summary. */
export const failedOf = (outcomes: ReadonlyArray<string>): ReadonlyArray<string> => Arr.filter(outcomes, (o) => o.startsWith("failed:"))

/**
 * Asks about `samples` random addresses in an area, one at a time, through the host's latch; returns counts only.
 * Once the host has stopped nothing is drawn or asked: each home wanted is stopped, and fails (a recheck of 30 included).
 */
export const sample = (collectorId: string, area: LiveSample.Area, samples: number, latch: LiveRefusal.Latch = latchOf(collectorId)) =>
  Effect.gen(function*() {
    const tallies: Tallies = { seen: [], fidelity: [], lastDays: [], stopped: [] }
    const unasked = latch.halted()
    const sampled = unasked ? [] : yield* LiveSample.randomAddresses(area, samples)
    const retried = unasked
      ? Arr.makeBy(samples, (): CoreTesting.Retried<Outcome> => ({ outcome: latch.stopped(), flaky: Option.none() }))
      : yield* Effect.forEach(sampled, (s) => latch.ask(classify(collectorId, s, tallies)).pipe(Effect.tap(() => latch.halted() ? Effect.void : Effect.sleep(PACE))))
    const outcomes = CoreTesting.outcomesOf(retried)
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
      flaky: CoreTesting.flakyOf(retried),
      unknownTypes: Arr.dedupe(tallies.seen),
      lastDayRange: lastDays.length === 0 ? [] : [lastDays[0], lastDays[lastDays.length - 1]],
      sameDaysAsKlikoGroep: Arr.filter(tallies.fidelity, (f) => f === "same").length,
      differentDays: Arr.filter(tallies.fidelity, (f) => f !== "same")
    }
  })
