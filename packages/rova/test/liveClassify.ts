/**
 * The ROVA live test's sampling, apart from `live.test.ts` so its stop is tested offline (`hostLatch.test.ts`): the
 * oracle (ROVA's raw API), the GRIP diagnostics, each home's outcome, and `sample`, which asks every home through the
 * host's latch (`hostLatch`). Fixed words and counts only.
 */
import { Calendar, CollectorUnavailable, PickupType, PlainDate, Testing as CoreTesting } from "@kliko/core"
import { LiveOutcome, LiveRefusal, LiveSample } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Schema from "effect/Schema"
import { GripLocation } from "../src/schemas/Wire.ts"
import * as GripDiagnostic from "./gripDiagnostic.ts"

/** What happened to one address, as a tag: errors are reduced to their tag, so a failure never prints the address. */
type Outcome =
  | "nextYear" // resolved at ROVA; regular pickups after January next year
  | "thisYearOnly" // resolved at ROVA; pickups, but none next calendar year
  | "noSchedule" // resolved at ROVA; ROVA lists no day at all (shared containers)
  | "dropOffOnly" // resolved at ROVA; days, but none for a regular bin (a drop-off truck, an unmapped stream)
  | "elsewhere" // resolved at another collector
  | "missedPlain" // not found, no letter or addition
  | "missedSuffix" // not found or ambiguous, with a letter or addition
  | `failed:${string}` // anything else, by error tag, twice in a row

const NOT_REGULAR: ReadonlyArray<string> = ["TREE", "BRANCHES", "TEXTILE", "MOBILE_DROP_OFF"]

/** Streams no rule maps, seen and accepted as shown under ROVA's own name (see VERIFICATION.md). */
export const KNOWN_UNMAPPED: ReadonlyArray<string> = ["Medisch afval"]

const RawDay = Schema.Struct({ date: Schema.String })
const RawGrip = Schema.Struct({
  nextDate: Schema.NullOr(Schema.Struct({ date: Schema.String })),
  fullSchedule: Schema.Array(Schema.String)
})

/**
 * The oracle: every day ROVA publishes for an address between two dates, calendar and GRIP-wagen,
 * read straight from its API with nothing of the SDK's. Kliko must show exactly these days.
 */
const publishedDays = (at: Calendar.Located, from: string, to: string) =>
  Effect.gen(function*() {
    const [postalCode = "", houseNumber = "", addition = ""] = at.address.id.split(":")
    // A 403 or 429 fails the request, so each request's failure is in the words the host's latch and the nightly
    // summary read (`LiveOutcome.oracle`: `refused: oracle: HTTP 403`, `timeout`, `network`), each within 30 s.
    const client = (yield* HttpClient.HttpClient).pipe(
      HttpClient.mapRequest(HttpClientRequest.setHeader("Accept", "application/json")),
      HttpClient.filterStatus((status) => status !== 403 && status !== 429)
    )
    const json = <S extends Schema.Top>(path: string, params: Record<string, string>, schema: S) =>
      LiveOutcome.oracle(client.get(`https://www.rova.nl${path}`, { urlParams: params }).pipe(
        Effect.flatMap((response) => response.status === 204 ? Effect.succeed(Option.none()) : Effect.map(HttpClientResponse.schemaBodyJson(schema)(response), Option.some))
      ))
    const years = Arr.range(Number(from.slice(0, 4)), Number(to.slice(0, 4)))
    const calendarDays = yield* Effect.forEach(years, (year) =>
      json("/api/waste-calendar/year", { postalcode: postalCode, houseNumber, addition, year: String(year) }, Schema.Array(RawDay)))
    const grip = yield* json("/api/my-rova/grip/location", { postalCode, housenumber: houseNumber, addition, token: "" }, RawGrip)
    const gripDays = Option.match(grip, {
      onNone: () => [],
      onSome: (g) => [...g.fullSchedule, ...(g.nextDate === null ? [] : [g.nextDate.date])]
    })
    const days = [...Arr.flatMap(Arr.getSomes(calendarDays), Arr.map((d) => d.date)), ...gripDays]
    return Arr.dedupe(Arr.sort(Arr.filter(Arr.map(days, (d) => d.slice(0, 10)), (d) => d >= from && d <= to), Order.String))
  })

/**
 * What the GRIP endpoint answers, in fixed words only: never a value from the body, and no digits
 * (the nightly summary turns every digit into `#`). The SDK reports every GRIP answer it cannot read
 * as "unreadable response"; this tells the nightly log which answer it was.
 */
export const gripShape = (status: number, contentType: string, body: Option.Option<unknown>, addressStatus: number): string => {
  const json = contentType.startsWith("application/json")
  const kind = status >= 500 ? "a server error" : status >= 400 ? "a client error" : status >= 300 ? "a redirect" : "another success"
  if (status === 204) return "no content"
  const parsed = Option.getOrUndefined(body)
  if (status === 500 && json && Schema.is(Schema.Struct({ code: Schema.Literal("ADDRESS_INVALID") }))(parsed)) {
    return `address invalid, ${addressStatus === 200 ? "yet the address endpoint knows it" : "nor does the address endpoint know it"}`
  }
  if (status !== 200) return `${kind}${json ? " with JSON" : ""}`
  if (!json) return "not JSON"
  if (Option.isNone(body)) return "JSON that does not parse"
  // Judged by the SDK's own schema: a shape only the loose oracle reads (a new date form) is not "readable now".
  if (Option.isSome(Schema.decodeUnknownOption(GripLocation)(parsed))) return "readable now"
  return Schema.is(RawGrip)(parsed) ? "readable raw, not by the SDK" : "another shape"
}

/**
 * A diagnostic's request that ROVA refused (403, 429) stops the host (`LiveRefusal`). The diagnostic leaves the
 * home's own answer as it was (`gripDiagnostic.ts`); the home's second try then finds the host stopped, and says so.
 */
const refusedBy = (latch: LiveRefusal.Latch) => (response: { readonly status: number }) =>
  response.status === 403 || response.status === 429 ? latch.guard(Effect.succeed(`failed:refused: oracle: HTTP ${response.status}`)) : Effect.void

/** Asks the GRIP and address endpoints again, raw, and names the GRIP answer with {@link gripShape}. */
const gripAnswer = (at: Calendar.Located, latch: LiveRefusal.Latch) =>
  Effect.gen(function*() {
    const [postalCode = "", houseNumber = "", addition = ""] = at.address.id.split(":")
    const client = yield* HttpClient.HttpClient
    const get = (path: string, params: Record<string, string>) =>
      client.get(`https://www.rova.nl${path}`, { urlParams: params, headers: { Accept: "application/json" } })
    const grip = yield* get("/api/my-rova/grip/location", { postalCode, housenumber: houseNumber, addition, token: "" }).pipe(Effect.tap(refusedBy(latch)))
    const body = yield* grip.json.pipe(Effect.map(Option.some), Effect.orElseSucceed(() => Option.none()))
    const address = yield* get("/api/address", { postalCode, housenumber: houseNumber, addition }).pipe(Effect.tap(refusedBy(latch)))
    return gripShape(grip.status, grip.headers["content-type"] ?? "", body, address.status)
  }).pipe(Effect.orElseSucceed(() => "no answer"))

/**
 * The diagnostic's one request for a home GRIP refused: its calendar for the year the next-year rule judges, counted
 * by {@link GripDiagnostic.calendarSeen}. The answer is never kept or logged.
 */
const refusedCalendar = (at: Calendar.Located, today: PlainDate.PlainDate, latch: LiveRefusal.Latch) =>
  Effect.gen(function*() {
    const [postalCode = "", houseNumber = "", addition = ""] = at.address.id.split(":")
    const client = yield* HttpClient.HttpClient
    const response = yield* client.get("https://www.rova.nl/api/waste-calendar/year", {
      urlParams: { postalcode: postalCode, houseNumber, addition, year: String(GripDiagnostic.diagnosticYear(today)) },
      headers: { Accept: "application/json" }
    }).pipe(Effect.tap(refusedBy(latch)))
    const body = yield* response.json.pipe(Effect.orElseSucceed(() => undefined))
    return GripDiagnostic.calendarSeen(response.status, body)
  }).pipe(Effect.timeout("10 seconds"))

const classify = (sampled: LiveSample.Sampled, seen: Array<string>, fidelity: Array<string>, early: Array<number>, stopped: Array<ReadonlyArray<string>>, home: GripDiagnostic.Slot, latch: LiveRefusal.Latch) =>
  Effect.gen(function*() {
    const calendar = yield* Calendar.Calendar
    const today = yield* PlainDate.today()
    const at = yield* calendar.resolve(sampled.input)
    if (at.collector.id !== "rova") return "elsewhere" satisfies Outcome
    const to = PlainDate.addDays(today, 400)
    // ROVA's window here: from its first day when it takes the municipality over later.
    const window = CoreTesting.windowAt(calendar.collectors, at)
    const from = CoreTesting.firstAsked(window, today)
    // A GRIP answer the SDK could not read is asked again raw, so the log says which answer it was.
    const all = yield* calendar.pickups(at, { from: CoreTesting.lookBack(today), to }).pipe(
      Effect.catchTag("CollectorUnavailable", (error) =>
        // A refusal or a host Kliko could not reach is the home's outcome as it is: nothing more is asked of the host.
        error.detail.startsWith("grip:") && !LiveRefusal.isRefusal(LiveOutcome.failed(error)) && LiveRefusal.unreachableOf(LiveOutcome.failed(error)) === undefined
          ? Effect.flatMap(gripAnswer(at, latch), (shape) => {
            const named = new CollectorUnavailable({ ...error, detail: `${error.detail} (${shape})` })
            // A refused home: count whether ROVA published its calendar, then fail exactly as before (a diagnostic, never a verdict).
            return GripDiagnostic.isGripRefusal(error)
              ? GripDiagnostic.recordThenFail(named, home, refusedCalendar(at, today, latch))
              : Effect.fail(named)
          })
          : Effect.fail(error))
    )
    const pickups = Arr.filter(all, (p) => p.date >= from)
    const published = yield* publishedDays(at, today, to)
    // Days ROVA lists before its first day: never shown, only counted.
    if (Arr.some(published, (d) => d < from)) early.push(1)
    // Every day ROVA publishes from its first day, and no other: compared with its raw API.
    const shown = Arr.dedupe(Arr.sort(Arr.map(pickups, (p) => p.date), Order.String))
    fidelity.push(CoreTesting.compareDays(Arr.filter(published, (d) => d >= from), shown))
    seen.push(...Arr.map(Arr.filter(pickups, (p) => PickupType.PickupType.guards.Unknown(p.type)), (p) => PickupType.key(p.type)))
    // Only mapped bins count: a drop-off truck or an unknown stream is never proof of a collection.
    // The days just past count too: a home whose bins stopped then is "this year only", not a home without bins.
    const regular = Arr.filter(all, (p) =>
      !Arr.contains(NOT_REGULAR, PickupType.key(p.type)) && !PickupType.PickupType.guards.Unknown(p.type))
    // Next year counts as published only with a pickup after January.
    // In December, next year must be published: a pickup after January. The rest of the year the
    // calendar must still run ahead (a pickup more than two weeks out), so January isn't "this year only".
    // A dated switch moves the bar to this collector's own window in the municipality (see `reach`).
    const outcome = CoreTesting.calendarOf(regular, today, CoreTesting.windowAt(calendar.collectors, at))
    stopped.push(CoreTesting.stoppedTypes(regular, today, CoreTesting.windowAt(calendar.collectors, at)))
    return (outcome === "noSchedule" && published.length > 0 ? "dropOffOnly" : outcome) satisfies Outcome
  }).pipe(
    Effect.catch((error): Effect.Effect<Outcome> => {
      // Our own fixed wording, never response content: safe to count.
      if (error._tag === "CollectorUnavailable") return Effect.succeed(LiveOutcome.failed(error) satisfies Outcome)
      if (error._tag === "OracleFailure") return Effect.succeed(error.outcome satisfies Outcome)
      const missed: Outcome = sampled.hasSuffix || error._tag === "AmbiguousAddress" ? "missedSuffix" : "missedPlain"
      const failed: Outcome = `failed:${error._tag}`
      return Effect.succeed(error._tag === "AddressNotFound" || error._tag === "AmbiguousAddress" ? missed : failed)
    })
  )

const count = (outcomes: ReadonlyArray<Outcome>, outcome: Outcome) => Arr.filter(outcomes, (o) => o === outcome).length

/**
 * One latch for the whole file (`LiveRefusal`): the SDK, the oracle and the diagnostics ask one host, www.rova.nl. Its
 * first 403 or 429, or three homes in a row it could not be reached for (a timeout or a failed connection), stops
 * every municipality and every later check for the rest of the file. Any answer resets the count, ROVA's ordinary
 * refusals of one address included: GRIP refusing a home ROVA knows (`addressGone` on `grip:`, its 500
 * `ADDRESS_INVALID`) and an address outside ROVA's area (500 `adres_niet_in_werkgebied`, read as `address: HTTP 500`).
 * Neither names HTTP 403 or 429, and neither is a timeout or a failed connection. VERIFICATION.md records no 403 or
 * 429 for one address, so either is read as a refusal of the whole host.
 */
export const hostLatch: LiveRefusal.Latch = LiveRefusal.makeLatch("ROVA at www.rova.nl")

/**
 * Asks about `samples` random addresses in a municipality, two at a time, each through the host's latch; returns
 * counts only. `progress` gets the counts of the homes judged so far after each one (`LiveSample.judgeEach`), so a
 * first sample cut off still says how far it got. Once the host has stopped nothing is drawn or asked: each home
 * wanted is stopped, and fails.
 */
export const sample = (code: string, samples: number, progress: (sofar: Tally) => void = () => {}, latch: LiveRefusal.Latch = hostLatch) =>
  Effect.gen(function*() {
    const seen: Array<string> = []
    const fidelity: Array<string> = []
    const early: Array<number> = []
    const stopped: Array<ReadonlyArray<string>> = []
    const unasked = latch.halted()
    const sampled = unasked ? [] : yield* LiveSample.randomAddresses({ code }, samples)
    const homes = Arr.map(sampled, () => GripDiagnostic.slot())
    const tallyOf = (retried: ReadonlyArray<CoreTesting.Retried<Outcome>>, judged: typeof sampled): Tally => {
      const outcomes = CoreTesting.outcomesOf(retried)
      return {
        tried: outcomes.length,
        withSuffix: Arr.filter(judged, (x) => x.hasSuffix).length,
        nextYear: count(outcomes, "nextYear"),
        thisYearOnly: count(outcomes, "thisYearOnly"),
        stoppedTypes: CoreTesting.countStopped(stopped),
        noSchedule: count(outcomes, "noSchedule"),
        dropOffOnly: count(outcomes, "dropOffOnly"),
        elsewhere: count(outcomes, "elsewhere"),
        missedPlain: count(outcomes, "missedPlain"),
        missedSuffix: count(outcomes, "missedSuffix"),
        failed: Arr.filter(outcomes, (o) => o.startsWith("failed:")),
        flaky: CoreTesting.flakyOf(retried),
        unknownPairs: Arr.dedupe(seen),
        sameDaysAsPublished: Arr.filter(fidelity, (f) => f === "same").length,
        // Homes with days ROVA lists before its first day here: hidden, counted to show the window does its work.
        daysBeforeStart: early.length,
        differentDays: Arr.filter(fidelity, (f) => f !== "same"),
        // Homes GRIP refused at least once, by whether ROVA published their calendar (a diagnostic: their outcomes are unchanged).
        gripRefused: GripDiagnostic.tally(homes)
      }
    }
    if (unasked) return tallyOf(Arr.makeBy(samples, (): CoreTesting.Retried<Outcome> => ({ outcome: latch.stopped(), flaky: Option.none() })), [])
    return yield* LiveSample.judgeEach(sampled, (s, i) =>
      latch.ask(classify(s, seen, fidelity, early, stopped, homes[i] ?? GripDiagnostic.slot(), latch)), tallyOf, progress, 2)
  })

/** One sample's counts (`sample`): counts, lists of tags, counts by type; never an address. */
export interface Tally {
  readonly tried: number
  readonly withSuffix: number
  readonly nextYear: number
  readonly thisYearOnly: number
  readonly stoppedTypes: Readonly<Record<string, number>>
  readonly noSchedule: number
  readonly dropOffOnly: number
  readonly elsewhere: number
  readonly missedPlain: number
  readonly missedSuffix: number
  readonly failed: ReadonlyArray<string>
  readonly flaky: ReadonlyArray<string>
  readonly unknownPairs: ReadonlyArray<string>
  readonly sameDaysAsPublished: number
  readonly daysBeforeStart: number
  readonly differentDays: ReadonlyArray<string>
  readonly gripRefused: ReturnType<typeof GripDiagnostic.tally>
}

/**
 * One lookup outside the samples (the live test's own answers, the excluded municipalities), through the host's
 * latch: the error's tag, the host's failure as `LiveOutcome.failed` words it (so a refusal or an unreachable host
 * counts there), or "found". Once the host has stopped it asks nothing and answers stopped. Never the address.
 */
export const ownAnswer = <E extends { readonly _tag: string }, R>(lookup: Effect.Effect<unknown, E, R>, latch: LiveRefusal.Latch = hostLatch) =>
  latch.guard(lookup.pipe(
    Effect.map(() => "found"),
    Effect.catch((e) => Effect.succeed(e instanceof CollectorUnavailable ? LiveOutcome.failed(e) : e._tag))
  ))

/** The host had stopped before a watch's probe: nothing was asked. */
export class HostStopped extends Schema.TaggedError<HostStopped>()("HostStopped", {}) {}

/**
 * A watch's probe of one home (`PublicationWatch.probe`) through the host's latch: nothing is asked once the host has
 * stopped (`HostStopped`), and the probe's answer or failure counts there as any lookup's does, its own outcome
 * unchanged.
 */
export const watched = <A, E, R>(probe: Effect.Effect<A, E, R>, latch: LiveRefusal.Latch = hostLatch): Effect.Effect<A, E | HostStopped, R> =>
  Effect.suspend((): Effect.Effect<A, E | HostStopped, R> => latch.halted() ? Effect.fail(new HostStopped()) : probe).pipe(
    Effect.tap(() => latch.guard(Effect.succeed("answered"))),
    Effect.tapError((e) => e instanceof CollectorUnavailable ? latch.guard(Effect.succeed(LiveOutcome.failed(e))) : Effect.void)
  )
