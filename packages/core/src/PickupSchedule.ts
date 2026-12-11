/**
 * Pickups, in domain terms.
 */
import * as Schema from "effect/Schema"
import { PickupType } from "./PickupType.ts"
import { PlainDate } from "./PlainDate.ts"

/** One type and all its dates in the requested range, as the API groups them. */
export const PickupSchedule = Schema.Struct({
  type: PickupType,
  dates: Schema.Array(PlainDate)
})
export interface PickupSchedule extends Schema.Schema.Type<typeof PickupSchedule> {}

/** One collection: a type on a day. */
export const Pickup = Schema.Struct({
  date: PlainDate,
  type: PickupType
})
export interface Pickup extends Schema.Schema.Type<typeof Pickup> {}

/** A pickup relative to today (Europe/Amsterdam): 0 is today, 1 tomorrow. */
export const UpcomingPickup = Schema.Struct({
  date: PlainDate,
  type: PickupType,
  daysFromToday: Schema.Int
})
export interface UpcomingPickup extends Schema.Schema.Type<typeof UpcomingPickup> {}
