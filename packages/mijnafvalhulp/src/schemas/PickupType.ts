/**
 * What an Afvalhulp product means. Afvalhulp names each collection by the
 * municipality's own product name (`GFT`, `Papier`, `PMD+`), so every
 * registry entry has its own table (`products`), read from the
 * municipality's own description of each stream (see `VERIFICATION.md`).
 *
 * A product an entry's table does not list is `Unknown` under its name:
 * shown as "check with your collector", never as a bin to put out.
 */
import { PickupType } from "@kliko/core"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Record from "effect/Record"

/** The type of a product under an entry's table. */
export const fromProduct = (rules: Readonly<Record<string, PickupType.KnownPickupTypeKey>>, product: string): PickupType.PickupType =>
  Option.match(Record.get(rules, product), {
    onNone: () => PickupType.PickupType.cases.Unknown.make({ text: product }),
    onSome: PickupType.fromKey
  })

/** Schedules in `PickupType.Order`: known types in a fixed order, then the others by name. */
export const ScheduleOrder: Order.Order<{ readonly type: PickupType.PickupType }> = Order.mapInput(
  PickupType.Order,
  (schedule) => schedule.type
)
