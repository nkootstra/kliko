/**
 * The calendar for one unit: its Afvalwijzer rows, read as rules
 * (`schemas/Rule.ts`) and turned into dates.
 *
 * The unit's calendar is known as far as its least-known collection: every
 * dated collection stops at the earliest `knownUntil` among them. So if the
 * green bin's even/odd weeks are known only until 3 January, the calendar
 * ends there for the bulky waste too, and `calendar_known_until` says how far
 * the whole calendar goes, never that one bin silently stopped. A collection
 * Kliko can't date (`Unresolved`) gets no dates: when its type is known it is
 * returned as an unresolved schedule (shown as "dates unknown", never as
 * days), and it is counted in the log by reason.
 */
import {
  type Collector,
  InvalidParameters,
  type PickupSchedule,
  PickupType,
  PlainDate,
  type UnresolvedReason,
  unresolvedSchedule
} from "@kliko/core"
import * as Arr from "effect/Array"
import type * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Rec from "effect/Record"
import * as Schema from "effect/Schema"
import { type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import { datesOf, knownUntil, type ParitySettings, read, Reading, type RowReason } from "../schemas/Rule.ts"
import { RULE_FIELDS, RuleRow } from "../schemas/Wire.ts"
import { filtersOf, keyFromId, keyOf } from "./findAddresses.ts"
import type { Rows } from "./request.ts"

export type SchedulesError = InvalidParameters | UpstreamError

/** Schedules in `PickupType.Order`: known types in a fixed order, then the rest by name. */
export const ScheduleOrder: Order.Order<{ readonly type: PickupType.PickupType }> = Order.mapInput(
  PickupType.Order,
  (schedule) => schedule.type
)

type Dated = Data.TaggedEnum.Value<Reading, "Dated">

/**
 * The schedules a unit's readings give in a range, seen from `today`. Pure.
 * Every collection stops at the earliest `knownUntil` (see the module
 * comment); with nothing known, there are none.
 */
export const toSchedules = (
  readings: ReadonlyArray<Reading>,
  range: { readonly from: PlainDate.PlainDate; readonly to: PlainDate.PlainDate },
  today: PlainDate.PlainDate,
  parity: ParitySettings
): ReadonlyArray<PickupSchedule> => {
  // A schedule whose days are not known from today on (even/odd weeks past the last proven
  // ISO year) is left out, like any rule Kliko can't date; the others still show.
  const known = Arr.getSomes(Arr.map(Arr.filter(readings, Reading.$is("Dated")), (d: Dated) =>
    Option.map(knownUntil(d.recurrence, today, parity), (end) => ({ reading: d, end }))))
  // Cut at the earliest limit, so no type silently runs out before another.
  const to = Arr.reduce(known, range.to, (min, k) => (k.end < min ? k.end : min))
  const schedules = Arr.filter(
    Arr.map(known, ({ reading }): PickupSchedule => ({
      type: reading.type,
      dates: datesOf(reading, { from: range.from, to }, parity),
      putOut: reading.putOut
    })),
    (schedule) => Arr.isReadonlyArrayNonEmpty(schedule.dates)
  )
  return Arr.sort([...schedules, ...undated(readings)], ScheduleOrder)
}

/**
 * The kerbside collections Amsterdam lists but Kliko can't date, one per type
 * and reason: shown as such, never as days. A row whose type is not known
 * (an unfamiliar fraction and route type) is not a collection Kliko can name.
 */
const undated = (readings: ReadonlyArray<Reading>): ReadonlyArray<PickupSchedule> =>
  Arr.dedupeWith(
    Arr.flatMap(Arr.filter(readings, Reading.$is("Unresolved")), (u: Data.TaggedEnum.Value<Reading, "Unresolved">) =>
      u.type === undefined ? [] : [unresolvedSchedule(u.type, reasonOf(u.reason))]),
    (a: PickupSchedule, b: PickupSchedule) => PickupType.equals(a.type, b.type) && a.unresolved === b.unresolved
  )

/** A start week Amsterdam doesn't publish is not a rule Kliko misreads: the two are told apart. */
const reasonOf = (reason: RowReason): UnresolvedReason =>
  reason === "4-weekly without a start date" ? "start_date_unknown" : "rule_not_understood"

const ruleText = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

/** A unit's rules, apart from which listing they came from: equal when two listings say the same. */
const rulesOf = (rows: ReadonlyArray<RuleRow>): Effect.Effect<string, UpstreamDecodeError> =>
  Effect.forEach(rows, ({ bagNummeraanduidingId: _id, gebruiksdoelWoonfunctie: _home, ...rule }) => ruleText(rule)).pipe(
    Effect.map((texts) => Arr.join(Arr.sort(texts, Order.String), "\n")),
    // Rows decoded from JSON always encode back to it; this cannot happen.
    Effect.mapError(() => new UpstreamDecodeError({ operation: "calendar", issue: "a rule could not be compared" }))
  )

/** A listing marked as a home (`gebruiksdoelWoonfunctie` not false on its rows). */
const isHome = (rows: ReadonlyArray<RuleRow>): boolean => Arr.some(rows, (row) => row.gebruiksdoelWoonfunctie !== false)

/**
 * The unit's rows, read as rules. Rows about another unit are an unreadable
 * answer; none at all, an address Amsterdam no longer knows. Amsterdam lists
 * the odd address twice, under two BAG ids: read once. When one listing is a
 * home and the other is not (each with its own rules), the home's is read.
 * Two home listings that say different things are an unreadable answer: no
 * way to know which is meant.
 */
export const readings = (rows: Rows) =>
  Effect.fn("Amsterdam.readings")(function*(
    addressId: string
  ): Effect.fn.Return<ReadonlyArray<Reading>, InvalidParameters | UpstreamError> {
    const key = yield* keyFromId(addressId)
    const all = yield* rows("calendar", filtersOf(key), RULE_FIELDS, RuleRow)
    const listings = Rec.values(Arr.groupBy(all, (row) => row.bagNummeraanduidingId))
    const same = (a: ReturnType<typeof keyOf>) =>
      a.postCode === key.postCode && a.houseNumber === key.houseNumber && a.letter === key.letter &&
      a.addition === key.addition
    if (!Arr.isReadonlyArrayNonEmpty(all)) {
      // Not "no pickups": an address Amsterdam listed a moment ago has gone.
      return yield* new UpstreamDecodeError({ operation: "calendar", issue: "Amsterdam no longer knows this address", reason: "addressGone" })
    }
    if (!Arr.every(all, (row) => same(keyOf(row)))) {
      return yield* new UpstreamDecodeError({ operation: "calendar", issue: "the answer names another address" })
    }
    const homes = Arr.filter(listings, isHome)
    const used = Arr.isReadonlyArrayNonEmpty(homes) ? homes : listings
    if (Arr.dedupe(yield* Effect.forEach(used, rulesOf)).length !== 1) {
      return yield* new UpstreamDecodeError({ operation: "calendar", issue: "two listings of the address disagree" })
    }
    const first = used[0] ?? []
    const today = yield* PlainDate.today()
    return Arr.map(first, (row) => read(row, today))
  })

/** The pickups for an address between two dates (inclusive), grouped by type. */
export const schedules = (rows: Rows, parity: ParitySettings) => {
  const readingsOf = readings(rows)
  return Effect.fn("Amsterdam.schedules")(function*(
    query: Collector.ScheduleQuery
  ): Effect.fn.Return<ReadonlyArray<PickupSchedule>, SchedulesError> {
    yield* Effect.annotateCurrentSpan({ from: query.from, to: query.to })
    if (query.from > query.to) {
      return yield* new InvalidParameters({ message: `The range starts (${query.from}) after it ends (${query.to})` })
    }
    const list = yield* readingsOf(query.addressId)
    const unresolved = Arr.filter(list, Reading.$is("Unresolved"))
    if (Arr.isReadonlyArrayNonEmpty(unresolved)) {
      yield* Effect.logDebug("amsterdam collections without dates").pipe(
        Effect.annotateLogs({ reasons: Arr.map(unresolved, (u) => `${u.fraction}: ${u.reason}`).join(", ") })
      )
    }
    return toSchedules(list, query, yield* PlainDate.today(), parity)
  })
}
