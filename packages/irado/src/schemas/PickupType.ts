/**
 * Irado's stream names, mapped onto Kliko's provider-neutral `PickupType`.
 *
 * Irado names each stream in lower case and gives no other label. Each rule
 * below comes from the names seen in the live calendars (December 2026,
 * Capelle aan den IJssel, Schiedam, Vlaardingen) read against Irado's own
 * description of the stream (see `VERIFICATION.md`, "Waste types"):
 *
 * - `rest`: the residual-waste kliko or minicontainer at the door.
 * - `gft`: the GFT kliko or minicontainer.
 * - `papier`: the paper and cardboard kliko or minicontainer.
 *
 * Irado also lists `kunststof` among an address's streams, but no calendar
 * sampled gave it a day: plastic, metal and drinks cartons go in the residual
 * waste in all three municipalities (Irado's own pages say so). Should it ever
 * come with days, it stays `Unknown` under its own name ("check with your
 * collector") until someone has looked at it: never a bin to put out. So does
 * any other name.
 */
import { PickupType } from "@kliko/core"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Record from "effect/Record"

/** The type of every stream name seen with days in the live calendars. */
export const rules: Readonly<Record<string, PickupType.KnownPickupTypeKey>> = {
  rest: "GREY",
  gft: "GREEN",
  papier: "PAPER"
}

/** The type of a stream name: a known one, or `Unknown` under the name itself. */
export const fromCode = (code: string): PickupType.PickupType =>
  Option.match(Record.get(rules, code), {
    onNone: () => PickupType.PickupType.cases.Unknown.make({ text: code }),
    onSome: PickupType.fromKey
  })

/** Schedules in `PickupType.Order`: known types in a fixed order, then the others by name. */
export const ScheduleOrder: Order.Order<{ readonly type: PickupType.PickupType }> = Order.mapInput(
  PickupType.Order,
  (schedule) => schedule.type
)
