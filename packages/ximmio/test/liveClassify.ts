/**
 * How the Ximmio live test samples a municipality and judges each home, and the oracle it compares with: moved out
 * of `live.test.ts` so it runs offline too (`firstSample.test.ts`, over the in-memory Ximmio), in a test file of its
 * own, whose draws never move the live test's. Counts and tags only: never an address.
 */
import { Calendar, CollectorUnavailable, PickupType, PlainDate, Testing as CoreTesting } from "@kliko/core"
import { LiveOutcome, LiveSample } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Schema from "effect/Schema"
import { Tenant } from "../src/index.ts"

/**
 * What happened to one address, as a tag. Errors are reduced to their tag
 * here, so an assertion failure can never print the address they carry.
 */
export type Outcome =
  | "nextYear" // resolved at the tenant; pickups next calendar year
  | "thisYearOnly" // resolved at the tenant; pickups, but none next calendar year
  | "noSchedule" // resolved at the tenant; no pickups at all (no kerbside collection)
  | "elsewhere" // resolved at another collector
  | "missedPlain" // not found, no letter or addition
  | "missedSuffix" // not found or ambiguous, with a letter or addition
  | `failed:${string}` // anything else, twice in a row: a collector's failure by reason and detail, others by error tag
  | `flaky:${string}` // failed once, then answered: reported, not failing

const RawCalendar = Schema.Struct({
  dataList: Schema.NullOr(Schema.Array(Schema.Struct({ pickupDates: Schema.Array(Schema.String) })))
})

/**
 * The oracle: every day the tenant publishes for an address between two dates, read straight from
 * Ximmio's API with nothing of the SDK's. Kliko must show exactly these days.
 */
export const publishedDays = (tenant: Tenant.Tenant, at: Calendar.Located, from: string, to: string) =>
  Effect.gen(function*() {
    const client = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk)
    const request = yield* HttpClientRequest.post(`${tenant.host}/api/GetCalendar`).pipe(
      HttpClientRequest.bodyJson({ companyCode: tenant.companyCode, uniqueAddressID: at.address.id, startDate: from, endDate: to })
    )
    const body = yield* Effect.flatMap(client.execute(request), HttpClientResponse.schemaBodyJson(RawCalendar))
    const days = Arr.flatMap(body.dataList ?? [], (entry) => Arr.map(entry.pickupDates, (d) => d.slice(0, 10)))
    return Arr.dedupe(Arr.sort(Arr.filter(days, (d) => d >= from && d <= to), Order.String))
  })

/** Not a household's own bin: a home with only these has no kerbside collection of its own. */
const NOT_REGULAR: ReadonlyArray<string> = ["TREE", "BRANCHES", "TEXTILE", "MOBILE_DROP_OFF"]

export const classify = (
  tenant: Tenant.Tenant,
  sampled: LiveSample.Sampled,
  unknown: Array<string>,
  last: Array<string>,
  fidelity: Array<string>,
  shortTypes: Array<string>,
  stopped: Array<ReadonlyArray<string>>
) =>
  Effect.gen(function*() {
    const calendar = yield* Calendar.Calendar
    const today = yield* PlainDate.today()
    const at = yield* calendar.resolve(sampled.input)
    if (at.collector.id !== tenant.id) return "elsewhere" satisfies Outcome
    const to = PlainDate.addDays(today, 400)
    // A tenant that starts here later is compared from its first day: before it, its days are not shown.
    const first = CoreTesting.windowAt(calendar.collectors, at).firstDay
    const from = Option.getOrElse(Option.filter(first, (d) => d > today), () => today)
    const all = yield* calendar.pickups(at, { from: CoreTesting.lookBack(today), to })
    const pickups = Arr.filter(all, (p) => p.date >= from)
    // Every day the tenant publishes, and no other: compared with its raw API.
    const shown = Arr.dedupe(Arr.sort(Arr.map(pickups, (p) => p.date), Order.String))
    fidelity.push(CoreTesting.compareDays(yield* publishedDays(tenant, at, from, to), shown))
    // Dated types no rule maps: Kliko can't say whether each is a bin to put out, so each must be looked at.
    unknown.push(...Arr.map(Arr.filter(pickups, (p) => PickupType.PickupType.guards.Unknown(p.type)), (p) => PickupType.key(p.type)))
    // Only regular bins count, as in the other platforms' checks: a home whose only entries are a
    // Christmas-tree round, branches, textiles or a drop-off truck has no kerbside collection of its own.
    // The days just past count too: a home whose bins stopped then is "this year only", not a home without bins.
    const regular = Arr.filter(all, (p) =>
      !Arr.contains(NOT_REGULAR, PickupType.key(p.type)) && !PickupType.isUnverified(p.type))
    // In December, next year must be published: a pickup after January. The rest of the year the
    // calendar must still run ahead (a pickup more than two weeks out), so January isn't "this year only".
    // A dated switch moves the bar to this collector's own window in the municipality (see `reach`).
    const outcome = CoreTesting.calendarOf(regular, today, CoreTesting.windowAt(calendar.collectors, at))
    stopped.push(CoreTesting.stoppedTypes(regular, today, CoreTesting.windowAt(calendar.collectors, at)))
    if (outcome === "noSchedule") return outcome
    // The last regular pickup listed: how far the calendar reaches (a date, never an address).
    last.push(Arr.reduce(regular, "", (max, p) => p.date > max ? p.date : max))
    // Which bins a short calendar has (type keys only): tells a real gap from a stray round.
    if (outcome === "thisYearOnly") shortTypes.push(...Arr.map(regular, (p) => PickupType.key(p.type)))
    return outcome
  }).pipe(
    Effect.catch((error): Effect.Effect<Outcome> => {
      const missed: Outcome = sampled.hasSuffix || error._tag === "AmbiguousAddress" ? "missedSuffix" : "missedPlain"
      // A collector's failure carries its reason and detail (`upstreamError: fetchAddress: rejected (code 164, …)`),
      // never an address, so the night's line says which code Ximmio sent (see `.github/live-check.md`).
      const failed: Outcome = error instanceof CollectorUnavailable ? LiveOutcome.failed(error) : `failed:${error._tag}`
      return Effect.succeed(error._tag === "AddressNotFound" || error._tag === "AmbiguousAddress" ? missed : failed)
    })
  )


const count = (outcomes: ReadonlyArray<Outcome>, outcome: Outcome) => Arr.filter(outcomes, (o) => o === outcome).length

/**
 * Asks about `samples` random addresses in a municipality; returns counts only. `progress` gets the counts of the
 * homes judged so far after each one (`LiveSample.judgeEach`), so a first sample cut off still says how far it got.
 */
export const sample = (tenant: Tenant.Tenant, code: string, samples: number, progress: (sofar: SampleTally) => void = () => {}) =>
  Effect.gen(function*() {
    const sampled = yield* LiveSample.randomAddresses({ code }, samples)
    const unknown: Array<string> = []
    const last: Array<string> = []
    const fidelity: Array<string> = []
    const shortTypes: Array<string> = []
    const stopped: Array<ReadonlyArray<string>> = []
    const tallyOf = (outcomes: ReadonlyArray<Outcome>): SampleTally => ({
      tried: outcomes.length,
      nextYear: count(outcomes, "nextYear"),
      thisYearOnly: count(outcomes, "thisYearOnly"),
      stopped: CoreTesting.countStopped(stopped),
      noSchedule: count(outcomes, "noSchedule"),
      elsewhere: count(outcomes, "elsewhere"),
      missedPlain: count(outcomes, "missedPlain"),
      missedSuffix: count(outcomes, "missedSuffix"),
      failed: Arr.filter(outcomes, (o) => o.startsWith("failed:")),
      flaky: Arr.filter(outcomes, (o) => o.startsWith("flaky:")),
      unknownTypes: Arr.dedupe(unknown),
      lastPickup: Arr.isArrayNonEmpty(last) ? [Arr.reduce(last, "9999", (a, b) => b < a ? b : a), Arr.reduce(last, "", (a, b) => b > a ? b : a)] : [],
      thisYearOnlyTypes: Arr.dedupe(shortTypes),
      sameDaysAsPublished: Arr.filter(fidelity, (f) => f === "same").length,
      differentDays: Arr.filter(fidelity, (f) => f !== "same")
    })
    return yield* LiveSample.judgeEach(
      sampled,
      (s) => CoreTesting.retryFailedOnce(classify(tenant, s, unknown, last, fidelity, shortTypes, stopped)),
      tallyOf,
      progress
    )
  })

/** One sample's counts (`sample`): counts, lists of tags, counts by type; never an address. */
export interface SampleTally {
  readonly tried: number
  readonly nextYear: number
  readonly thisYearOnly: number
  readonly stopped: Readonly<Record<string, number>>
  readonly noSchedule: number
  readonly elsewhere: number
  readonly missedPlain: number
  readonly missedSuffix: number
  readonly failed: ReadonlyArray<string>
  readonly flaky: ReadonlyArray<string>
  readonly unknownTypes: ReadonlyArray<string>
  readonly lastPickup: ReadonlyArray<string>
  readonly thisYearOnlyTypes: ReadonlyArray<string>
  readonly sameDaysAsPublished: number
  readonly differentDays: ReadonlyArray<string>
  readonly [key: string]: number | ReadonlyArray<string> | Readonly<Record<string, number>>
}
