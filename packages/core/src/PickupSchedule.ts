/**
 * Pickups, in domain terms.
 */
import * as Schema from "effect/Schema"
import { PickupType } from "./PickupType.ts"
import { PlainDate } from "./PlainDate.ts"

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
 * works out a clock time from it.
 */
export const PutOut = Schema.Struct({
  from: Schema.Literals(["EveningBefore", "SameDay"]),
  instruction: Schema.NonEmptyString
})
export interface PutOut extends Schema.Schema.Type<typeof PutOut> {}

/** One type and all its dates in the requested range, as the API groups them. */
export const PickupSchedule = Schema.Struct({
  type: PickupType,
  dates: Schema.Array(PlainDate),
  putOut: Schema.optionalKey(PutOut)
})
export interface PickupSchedule extends Schema.Schema.Type<typeof PickupSchedule> {}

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
