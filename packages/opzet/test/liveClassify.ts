/**
 * How the Opzet live test judges one sampled address, and the oracle it compares with: moved out of
 * `live.test.ts` so the classification runs offline too (`watches.test.ts`, over the in-memory
 * Opzet). Counts and tags only: never an address.
 */
import { Calendar, Collector, Municipality, PickupType, PlainDate, Testing as CoreTesting } from "@kliko/core"
import { LiveOutcome, LiveRefusal, LiveSample } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Cause from "effect/Cause"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientError from "effect/http/HttpClientError"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Schema from "effect/Schema"
import { Deployment } from "../src/index.ts"
import * as Streams from "./streams.ts"
import { judgedThrough, judgeHome, windowOf } from "./liveStart.ts"
import * as Watches from "./watches.ts"

/**
 * What happened to one address, as a tag. Errors are reduced to their tag
 * here, so an assertion failure can never print the address they carry.
 */
export type Outcome =
  | "nextYear" // resolved at the deployment; regular pickups after January next year
  | "thisYearOnly" // resolved at the deployment; pickups, but none next calendar year
  | "noSchedule" // resolved at the deployment; no regular bin pickups (no kerbside collection)
  | "noScheduleLastYear" // watches only: no pickups left, but regular days in the year looked back on
  | "unknownAhead" // watches only: no regular pickup past the bar, but an unmapped stream dated past it
  | "elsewhere" // resolved at another deployment
  | "missedPlain" // not found, no letter or addition
  | "missedSuffix" // not found or ambiguous, with a letter or addition
  | `failed:${string}` // anything else, by error tag, twice in a row

export const NOT_REGULAR = Watches.NOT_REGULAR

export const RawStream = Schema.Struct({
  id: Schema.Number,
  title: Schema.optionalKey(Schema.NullOr(Schema.String)),
  icon: Schema.optionalKey(Schema.NullOr(Schema.String))
})
export const RawEntry = Schema.Struct({ afvalstroom_id: Schema.Number, ophaaldatum: Schema.String })

/**
 * How often the oracle reads each year. Spaarnelanden leaves days out of some replies at random (6 of 98 on
 * 23 December 2026, see VERIFICATION.md), so there a day counts as published when any of three reads lists it.
 * Every day still comes from the deployment's own reply, and Kliko must show all of them and no other.
 */
export const readsPerYear = (deployment: string): number => deployment === "spaarnelanden" ? 3 : 1

/** An oracle request that failed, as its outcome in fixed words: never a URL, an id or a response. */
export class OracleFailure extends Data.TaggedError("OracleFailure")<{ readonly outcome: `failed:${string}` }> {}

/** How long one oracle request may take: it has no retries of its own, and a host that drops packets must not hang it. */
export const ORACLE_TIMEOUT = "30 seconds"

/**
 * The oracle's failure in words the latch and the nightly summary read: `refused: … HTTP 403` or `429` for a refusal
 * (counted as refused, like the SDK's), `oracle HTTP <status>` for another status, `network` or `timeout` for a host
 * that cannot be reached (`LiveRefusal`, `scripts/live-signals.ts`).
 */
export const oracleOutcome = (error: unknown): `failed:${string}` =>
  Cause.isTimeoutError(error)
    ? "failed:timeout: oracle: no answer within 30 seconds"
    : HttpClientError.isHttpClientError(error)
    ? error.reason._tag === "TransportError"
      ? "failed:network: oracle: network"
      : "response" in error.reason
      ? error.reason.response.status === 403 || error.reason.response.status === 429
        ? `failed:refused: oracle: HTTP ${error.reason.response.status}`
        : `failed:oracle HTTP ${error.reason.response.status}`
      : `failed:oracle ${error.reason._tag}`
    : "failed:oracle unreadable"

/** The oracle's own GET for an address at a deployment, decoded with `schema`, each failure an {@link OracleFailure}. */
const oracleGet = (deployment: Deployment.Deployment, at: Calendar.Located) =>
  Effect.gen(function*() {
    const client = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk)
    return <S extends Schema.Top>(path: string, schema: S) =>
      client.get(`${deployment.host}/rest/adressen/${encodeURIComponent(at.address.id)}${path}`).pipe(
        Effect.flatMap(HttpClientResponse.schemaBodyJson(schema)),
        Effect.timeout(ORACLE_TIMEOUT),
        Effect.mapError((error) => new OracleFailure({ outcome: oracleOutcome(error) }))
      )
  })

/**
 * One latch per host (`LiveRefusal`): the first 403 or 429 from a deployment's host, or three homes in a row it could
 * not be reached for, stops that host for the rest of the file; every other host keeps all its homes. Opzet's hosts
 * are one per deployment (the registry's test asserts it); one host's refusal says nothing of another's, even where
 * two resolve to one server. Opzet never answers 403 or 429 for one address: an unknown address is `[]`.
 */
const hostLatches = LiveRefusal.makeLatches((host) => `Opzet at ${new URL(host).hostname}`)

/** The latch of a deployment's host. */
export const latchOf = (deployment: Pick<Deployment.Deployment, "host">): LiveRefusal.Latch => hostLatches(deployment.host)

/**
 * The oracle: what a deployment publishes for an address between two dates, read straight from its API with nothing
 * of the SDK's: every published day with its stream (`streams.ts` reads what each stream is), up to the day the
 * deployment hands the municipality over. `days` are the days of every stream but those that are no collection;
 * Kliko must show exactly these days, and on each the bins `typesVerdict` reads.
 */
export const publishedCalendar = (
  deployment: Deployment.Deployment,
  at: Calendar.Located,
  from: string,
  to: string,
  /** Collects the title of every stream with a day in the range (for `MUST_STAY_UNDATED` in the live test). */
  dated: Array<string> = []
) =>
  Effect.gen(function*() {
    const get = yield* oracleGet(deployment, at)
    const streams = yield* get("/afvalstromen", Schema.Array(RawStream))
    const years = Arr.range(Number(from.slice(0, 4)), Number(to.slice(0, 4)))
    const reads = readsPerYear(deployment.id)
    const entries = Arr.flatten(yield* Effect.forEach(
      Arr.flatMap(Arr.range(1, reads), () => years),
      (year) => get(`/kalender/${year}`, Schema.Array(RawEntry))
    ))
    const handover = Arr.findFirst(deployment.handovers, (h) => h.municipality.code === at.municipality.code)
    const end = Option.match(handover, { onNone: () => to, onSome: (h) => h.lastDay < to ? h.lastDay : to })
    const inRange = Arr.filter(entries, (e) => e.ophaaldatum.slice(0, 10) >= from && e.ophaaldatum.slice(0, 10) <= end)
    const published: ReadonlyArray<Streams.Published> = Arr.dedupeWith(
      Arr.map(inRange, (e) => ({ date: e.ophaaldatum.slice(0, 10), stream: Option.getOrUndefined(Arr.findFirst(streams, (st) => st.id === e.afvalstroom_id)) })),
      (a, b) => a.date === b.date && a.stream?.id === b.stream?.id
    )
    const days = Streams.collectionDays(deployment.id, published)
    const collected = Arr.filter(published, (p) => p.stream === undefined || Streams.verdictOf(deployment.id, p.stream).verdict !== "skip")
    dated.push(...Arr.flatMap(streams, (st) => Arr.some(collected, (p) => p.stream?.id === st.id) ? [(st.title ?? "").trim()] : []))
    return { days, published }
  })

/** The days of `publishedCalendar`. */
export const publishedDays = (
  deployment: Deployment.Deployment,
  at: Calendar.Located,
  from: string,
  to: string,
  dated: Array<string> = []
) => Effect.map(publishedCalendar(deployment, at, from, to, dated), (c) => c.days)

/**
 * Kliko's days as `date|key`, for every pickup it shows under a bin of its own: "check with your collector"
 * (`Unknown`) and kinds named by the collector's word (`OtherKerbside`) are left out, as the oracle leaves out what
 * it cannot read.
 */
export const typedDays = (pickups: ReadonlyArray<{ readonly date: string; readonly type: PickupType.PickupType }>): ReadonlyArray<string> =>
  Arr.dedupe(Arr.flatMap(pickups, (p) =>
    PickupType.PickupType.guards.Unknown(p.type) || PickupType.PickupType.guards.OtherKerbside(p.type)
      ? []
      : [`${p.date}|${PickupType.key(p.type)}`]))

/** Per home, the bins compared (`typesVerdict`); across homes, the streams the oracle cannot read and the contradictions. */
export interface Typing {
  readonly verdicts: Array<string>
  readonly notTyped: Array<string>
  readonly contradictions: Array<string>
}

export const emptyTyping = (): Typing => ({ verdicts: [], notTyped: [], contradictions: [] })

/** The oracle's look back, for a watch: whether the deployment's raw calendar for `year` has a regular day for the address. */
export const hadRegularDays = (deployment: Deployment.Deployment, at: Calendar.Located, year: number) =>
  Effect.gen(function*() {
    const get = yield* oracleGet(deployment, at)
    return Watches.hasRegularDay(deployment, yield* get("/afvalstromen", Schema.Array(RawStream)), yield* get(`/kalender/${year}`, Schema.Array(RawEntry)))
  })

export const classify = (
  deployment: Deployment.Deployment,
  window: Collector.Window,
  sampled: LiveSample.Sampled,
  last: Array<string>,
  unknown: Array<string>,
  thisYear: Array<number>,
  fidelity: Array<string>,
  /** For a publication watch: the year to look back on for a home with no pickups left (see `Watches.watchOutcome`). */
  lookBack: Option.Option<number> = Option.none(),
  /** Collects the titles of the streams the home has days in (see `publishedDays`). */
  dated: Array<string> = [],
  /** Collects, per home, the kerbside types that stop while another goes on (`CoreTesting.stoppedTypes`). */
  stopped: Array<ReadonlyArray<string>> = [],
  /** Collects, per home, whether Kliko shows the published bins on each day (`Streams.typesVerdict`). */
  typing: Typing = emptyTyping()
) =>
  Effect.gen(function*() {
    const calendar = yield* Calendar.Calendar
    const today = yield* PlainDate.today()
    const at = yield* calendar.resolve(sampled.input)
    if (at.collector.id !== deployment.id) return "elsewhere" satisfies Outcome
    // From the deployment's first day there when that is still ahead (Kliko never shows a day before it), through
    // its last day: across a switch the Calendar shows the next collector's days after it.
    const from = CoreTesting.firstAsked(window, today)
    const to = Option.match(window.lastDay, {
      onNone: () => PlainDate.addDays(today, 400),
      onSome: (last) => (last < PlainDate.addDays(today, 400) ? last : PlainDate.addDays(today, 400))
    })
    // The days just past are read for the judgement only: a home whose bins stopped then is "this year only", not a
    // home without bins. A publication watch looks back on its own year instead (`lookBack`).
    const recent = Option.isNone(lookBack) ? CoreTesting.lookBack(today) : from
    const all = yield* calendar.pickups(at, { from: recent, to })
    const pickups = Arr.filter(all, (p) => p.date >= from)
    // Every day the deployment publishes, and no other: compared with its raw API.
    const shown = Arr.dedupe(Arr.sort(Arr.flatMap(pickups, (p) => [p.date]), Order.String))
    const datedHere: Array<string> = []
    const calendarRead = yield* publishedCalendar(deployment, at, from, to, datedHere)
    const compared = CoreTesting.compareDays(calendarRead.days, shown)
    // And on each day the bins the deployment publishes, read by the oracle (`streams.ts`).
    const typesCompared = Streams.typesVerdict(deployment.id, calendarRead.published, typedDays(pickups))
    // Dated streams no icon maps: each counts as a bin to put out, so each must be looked at.
    const unmapped = Arr.map(Arr.filter(pickups, (p) => PickupType.PickupType.guards.Unknown(p.type)), (p) => `${deployment.id}:${PickupType.key(p.type)}`)
    // Only regular bins count: an address whose only entries are a Christmas tree or branch round,
    // a textile run or a mobile drop-off truck has no kerbside collection of its own.
    // An unmapped stream is never proof of a collection either.
    const regularOf = (days: ReadonlyArray<(typeof pickups)[number]>) =>
      Arr.filter(days, (p) => !Arr.contains(NOT_REGULAR, PickupType.key(p.type)) && !PickupType.isUnverified(p.type))
    const regular = regularOf(pickups)
    // In a handover's last fortnight the judgement reads on across the switch (see `judgedThrough`).
    const through = judgedThrough(window, today)
    const across = through > to ? Option.some(regularOf(yield* calendar.pickups(at, { from: recent, to: through }))) : Option.none()
    // Opzet's year calendars run about a week into the next year, so a pickup in early January
    // proves nothing: next year counts as published only with a pickup after January.
    // In December, next year must be published: a pickup after January. The rest of the year the
    // calendar must still run ahead (a pickup more than two weeks out), so January isn't "this year only".
    // A dated switch moves the bar to this collector's own window in the municipality (see `reach`).
    const reach = CoreTesting.reach(today, window)
    const base = judgeHome(regularOf(all), across, reach)
    const stops = CoreTesting.stoppedTypes(regularOf(all), today, window)
    // Recorded after the home's last read (the read across a switch, or a watch's look back): a read that fails sends
    // the home to `retryFailedOnce`, which judges it again from the start, so a count taken before it would count the
    // home twice.
    const record = () => {
      fidelity.push(compared)
      typing.verdicts.push(typesCompared)
      typing.notTyped.push(...Streams.notTyped(deployment.id, calendarRead.published))
      typing.contradictions.push(...Streams.contradictions(deployment.id, calendarRead.published))
      dated.push(...datedHere)
      unknown.push(...unmapped)
      // The last regular pickup listed here: how far the calendar reaches (a date, never an address).
      if (regular.length > 0) last.push(Arr.reduce(regular, "", (max, p) => p.date > max ? p.date : max))
      // Homes with a regular pickup still this year: a collector that takes over only next year has none.
      if (Arr.some(regular, (p) => p.date.slice(0, 4) === today.slice(0, 4))) thisYear.push(1)
      stopped.push(stops)
    }
    if (Option.isNone(lookBack)) {
      record()
      return base satisfies Outcome
    }
    // A watch: next year under a new, unmapped icon counts as published; a run-out calendar is judged by last year's.
    const unknownAhead = Arr.some(pickups, (p) => PickupType.PickupType.guards.Unknown(p.type) && p.date > reach)
    const hadLastYear = base === "noSchedule" && !unknownAhead ? yield* hadRegularDays(deployment, at, lookBack.value) : false
    record()
    return Watches.watchOutcome(base, { unknownAhead, hadLastYear }) satisfies Outcome
  }).pipe(
    Effect.catch((error): Effect.Effect<Outcome> => {
      // The collector's failure with its reason and detail (`HTTP 403`, `network`), the oracle's in its own words: the
      // host's latch reads both.
      if (error._tag === "CollectorUnavailable") return Effect.succeed(LiveOutcome.failed(error))
      if (error._tag === "OracleFailure") return Effect.succeed(error.outcome)
      const missed: Outcome = sampled.hasSuffix || error._tag === "AmbiguousAddress" ? "missedSuffix" : "missedPlain"
      const failed: Outcome = `failed:${error._tag}`
      return Effect.succeed(error._tag === "AddressNotFound" || error._tag === "AmbiguousAddress" ? missed : failed)
    })
  )

export const count = (outcomes: ReadonlyArray<Outcome>, outcome: Outcome) => Arr.filter(outcomes, (o) => o === outcome).length

/**
 * The draws a deployment's live test samples a municipality from. A municipality another deployment serves too
 * (Middelburg, December 2026: two deployments, two hosts) is sampled by two tests whose host blocks run side by side,
 * so on one key which test took which draw would depend on timing: each gets its own key, named by its deployment.
 * Every other municipality keeps its plain key, so earlier runs' homes are drawn again from their seeds.
 */
export const drawsFor = (
  deployments: ReadonlyArray<Deployment.Deployment>,
  deployment: Deployment.Deployment,
  code: string,
  source: LiveSample.Draws = LiveSample.draws
): LiveSample.Draws =>
  Arr.some(deployments, (d) => d.id !== deployment.id && Arr.some(d.served, (m) => m.code === code))
    ? LiveSample.namespaced(source, deployment.id)
    : source

/**
 * Asks about `samples` random addresses in a municipality; returns counts only. `progress` gets the counts of the
 * homes judged so far after each one (`LiveSample.judgeEach`), so a first sample cut off still says how far it got.
 */
export const sample = (
  deployment: Deployment.Deployment,
  municipality: Municipality.Municipality,
  samples: number,
  lookBack: Option.Option<number> = Option.none(),
  progress: (sofar: SampleTally) => void = () => {},
  /** The host's latch: every home is asked through it (`latchOf`). */
  latch: LiveRefusal.Latch = latchOf(deployment)
) =>
  Effect.gen(function*() {
    const code = municipality.code
    const window = windowOf(deployment, municipality)
    const sampled = yield* LiveSample.randomAddresses({ code }, samples, drawsFor(Deployment.deployments, deployment, code))
    const last: Array<string> = []
    const unknown: Array<string> = []
    const thisYear: Array<number> = []
    const fidelity: Array<string> = []
    const dated: Array<string> = []
    const stopped: Array<ReadonlyArray<string>> = []
    const typing = emptyTyping()
    const tallyOf = (retried: ReadonlyArray<CoreTesting.Retried<Outcome>>): SampleTally => {
      const outcomes = CoreTesting.outcomesOf(retried)
      return {
        tried: outcomes.length,
        nextYear: count(outcomes, "nextYear"),
        thisYearOnly: count(outcomes, "thisYearOnly"),
        stoppedTypes: CoreTesting.countStopped(stopped),
        noSchedule: count(outcomes, "noSchedule"),
        noScheduleLastYear: count(outcomes, "noScheduleLastYear"),
        unknownAhead: count(outcomes, "unknownAhead"),
        elsewhere: count(outcomes, "elsewhere"),
        missedPlain: count(outcomes, "missedPlain"),
        missedSuffix: count(outcomes, "missedSuffix"),
        failed: Arr.filter(outcomes, (o) => o.startsWith("failed:")),
        flaky: CoreTesting.flakyOf(retried),
        unknownTypes: Arr.dedupe(unknown),
        withPickupsThisYear: thisYear.length,
        sameDaysAsPublished: Arr.filter(fidelity, (f) => f === "same").length,
        differentDays: Arr.filter(fidelity, (f) => f !== "same"),
        sameTypesAsPublished: Arr.filter(typing.verdicts, (f) => f === "same").length,
        differentTypes: Arr.filter(typing.verdicts, (f) => f !== "same"),
        // Dated streams the oracle cannot read (their days are compared, their bins not), and streams whose icon names
        // another bin than their title: names of waste streams, never an address.
        streamsNotTyped: Arr.dedupe(typing.notTyped),
        titleIconContradictions: Arr.dedupe(typing.contradictions),
        // Stream titles with a day, across the homes: names of waste streams, never an address.
        datedStreams: Arr.dedupe(dated),
        // The range of "last listed pickup" across homes: shows a calendar that stops early.
        lastPickup: Arr.isArrayNonEmpty(last) ? [Arr.reduce(last, "9999", (a, b) => b < a ? b : a), Arr.reduce(last, "", (a, b) => b > a ? b : a)] : []
      }
    }
    return yield* LiveSample.judgeEach(
      sampled,
      // A failed home is asked once more, as before; once the host is stopped, a home is stopped at once, unasked.
      (s) => latch.ask(classify(deployment, window, s, last, unknown, thisYear, fidelity, lookBack, dated, stopped, typing)),
      tallyOf,
      progress
    )
  })

/** One sample's counts (`sample`): counts, lists of tags or fixed wording, counts by type; never an address. */
export interface SampleTally {
  readonly tried: number
  readonly nextYear: number
  readonly thisYearOnly: number
  readonly stoppedTypes: Readonly<Record<string, number>>
  readonly noSchedule: number
  readonly noScheduleLastYear: number
  readonly unknownAhead: number
  readonly elsewhere: number
  readonly missedPlain: number
  readonly missedSuffix: number
  readonly failed: ReadonlyArray<string>
  readonly flaky: ReadonlyArray<string>
  readonly unknownTypes: ReadonlyArray<string>
  readonly withPickupsThisYear: number
  readonly sameDaysAsPublished: number
  readonly differentDays: ReadonlyArray<string>
  readonly sameTypesAsPublished: number
  readonly differentTypes: ReadonlyArray<string>
  readonly streamsNotTyped: ReadonlyArray<string>
  readonly titleIconContradictions: ReadonlyArray<string>
  readonly datedStreams: ReadonlyArray<string>
  readonly lastPickup: ReadonlyArray<string>
}
