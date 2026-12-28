/**
 * Pickups, in domain terms.
 */
import * as Arr from "effect/Array"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"
import { key, PickupType, ScheduleOrder } from "./PickupType.ts"
import { Order as DateOrder, PlainDate } from "./PlainDate.ts"

/**
 * When a collection may be put out, as the collector states it. Optional: a
 * collector that publishes no time leaves it out, and the bin goes out the
 * evening before, as residents expect.
 *
 * - `EveningBefore`: from the evening before the collection day.
 * - `SameDay`: only on the collection day itself (bags put out between 06.00
 *   and 07.30, say). Never "tonight" for tomorrow's collection.
 *
 * `instruction` is the collector's own text (Dutch), quoted as is; Kliko never
 * works out a clock time from it. `earliest` is the wall-clock time
 * (Europe/Amsterdam, `HH:MM`) from which it may go out, recorded by hand in a
 * registry only when the collector's text states one time for everyone;
 * absent when it states none or the time differs by district.
 */
export const LocalTime = Schema.String.check(Schema.isPattern(/^([01]\d|2[0-3]):[0-5]\d$/))

export const PutOut = Schema.Struct({
  from: Schema.Literals(["EveningBefore", "SameDay"]),
  instruction: Schema.NonEmptyString,
  earliest: Schema.optionalKey(LocalTime)
})
export interface PutOut extends Schema.Schema.Type<typeof PutOut> {}

/**
 * Why a collection the collector does list has no dates Kliko can give:
 * - `start_date_unknown`: a recurring schedule (every 4 weeks, say) whose
 *   start week the collector does not publish;
 * - `rule_not_understood`: a rule Kliko cannot read reliably;
 * - `not_published`: the collector lists the collection, but has not
 *   published its days yet (a new calendar without them);
 * - `no_days_published`: the collector's own calendar knows the address but
 *   publishes no collection days for it, and Kliko does not know whether or
 *   how it is collected (so never "no pickups"). The schedule's type names the
 *   collector's calendar (an `Unknown` with the collector's own words).
 * - `empty_in_january`: in January, a collector that keeps no history across
 *   New Year (`emptyInJanuary`) lists no day at all for the address. Its
 *   calendar for this year may not be published yet, or the home may have no
 *   kerbside collection: Kliko does not know which (so never "no pickups").
 *   The schedule's type is `ALL_COLLECTIONS` (`EMPTY_IN_JANUARY`).
 * - `no_bin_day_confirmed`: in a municipality that declares it
 *   (`Coverage.treeDayOnly`), Kliko can confirm no regular bin day from today
 *   on for the address. Other days the collector lists (a Christmas-tree day, a
 *   drop-off, a type Kliko does not know, which may be a bin) stay as they are.
 *   The coming bin days may not be published yet, or the home may have no
 *   kerbside bins: Kliko does not know which (so never "nothing goes out").
 *   The schedule's type is `BIN_COLLECTIONS` (`NO_BIN_DAY_CONFIRMED`).
 * - `no_further_days`: the collector's calendar goes on for the address, but
 *   leaves this collection out of it, and Kliko does not know whether it goes
 *   on. Its earlier days, if any, are in a schedule of their own.
 *
 * Kliko never guesses dates for any. For the first three the collection exists and its days are unknown; for
 * `no_days_published`, `empty_in_january`, `no_bin_day_confirmed` and `no_further_days` Kliko knows neither.
 */
export const UnresolvedReason = Schema.Literals(["start_date_unknown", "rule_not_understood", "not_published", "no_days_published", "empty_in_january", "no_bin_day_confirmed", "no_further_days"])
export type UnresolvedReason = typeof UnresolvedReason.Type

/** The type of the one `empty_in_january` schedule: every collection at the address, none of them dated. */
export const EMPTY_IN_JANUARY = "ALL_COLLECTIONS"

/** The type of the one `no_bin_day_confirmed` schedule: the address's bin collections, none of them dated from today on. */
export const NO_BIN_DAY_CONFIRMED = "BIN_COLLECTIONS"

/**
 * One type and all its dates in the requested range, as the API groups them.
 * With `unresolved`, the collector lists the type but Kliko cannot date it:
 * its `dates` are empty and never shown (the calendar drops them).
 */
export const PickupSchedule = Schema.Struct({
  type: PickupType,
  dates: Schema.Array(PlainDate),
  putOut: Schema.optionalKey(PutOut),
  unresolved: Schema.optionalKey(UnresolvedReason)
})
export interface PickupSchedule extends Schema.Schema.Type<typeof PickupSchedule> {}

/** A collection the collector lists for an address whose dates Kliko cannot work out. */
export const UnresolvedSchedule = Schema.Struct({
  type: PickupType,
  reason: UnresolvedReason
})
export interface UnresolvedSchedule extends Schema.Schema.Type<typeof UnresolvedSchedule> {}

/** A schedule Kliko cannot date, for a collector to return: no dates, ever. */
export const unresolvedSchedule = (type: PickupType, reason: UnresolvedReason): PickupSchedule => ({
  type,
  dates: [],
  unresolved: reason
})

/**
 * Pickups as schedules: one per type (by `PickupType.key`), every day once in
 * date order, in `PickupType.ScheduleOrder`. The put-out rule is read from the
 * first pickup of each type (in input order) and left out when there is none.
 * Pure. Every dated SDK shapes its schedules here, so a change to it changes
 * their answers: decide each one's `cacheRevision` by hand, as the SDK source
 * hashes do not cover core.
 */
export const schedulesByType = <P extends { readonly type: PickupType; readonly date: PlainDate }>(
  pickups: ReadonlyArray<P>,
  putOutOf: (first: P) => Option.Option<PutOut> = () => Option.none()
): ReadonlyArray<PickupSchedule> =>
  Arr.sort(
    Arr.map(Record.values(Arr.groupBy(pickups, (pickup) => key(pickup.type))), (group): PickupSchedule => {
      const first = Arr.headNonEmpty(group)
      const dates = Arr.dedupe(Arr.sort(Arr.map(group, (pickup) => pickup.date), DateOrder))
      return Option.match(putOutOf(first), {
        onNone: () => ({ type: first.type, dates }),
        onSome: (putOut) => ({ type: first.type, dates, putOut })
      })
    }),
    ScheduleOrder
  )

/** One collection: a type on a day. */
export const Pickup = Schema.Struct({
  date: PlainDate,
  type: PickupType,
  putOut: Schema.optionalKey(PutOut)
})
export interface Pickup extends Schema.Schema.Type<typeof Pickup> {}

/** A pickup relative to today (Europe/Amsterdam): 0 is today, 1 tomorrow. */
export const UpcomingPickup = Schema.Struct({
  date: PlainDate,
  type: PickupType,
  putOut: Schema.optionalKey(PutOut),
  daysFromToday: Schema.Int
})

/** Whether a pickup may go out the evening before: true unless the collector says only on the day. */
export const outTheEveningBefore = (pickup: { readonly putOut?: PutOut }): boolean =>
  pickup.putOut === undefined || pickup.putOut.from === "EveningBefore"
export interface UpcomingPickup extends Schema.Schema.Type<typeof UpcomingPickup> {}
