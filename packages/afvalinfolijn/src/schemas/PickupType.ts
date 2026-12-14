/**
 * Afvalinfolijn stream names, mapped onto Kliko's provider-neutral
 * `PickupType`.
 *
 * Each municipality on GSD's platform names its own streams (`Restafval` in
 * Bergen (L), `Fijn huishoudelijk restafval` in Oosterhout), and the ids
 * differ per municipality too, so each registry entry carries its own table
 * by name (`streams`), read against the municipality's own description of the
 * stream (see `VERIFICATION.md`, "Waste types"). A name no table lists is
 * `Unknown` under the name itself: shown as "check with your collector",
 * never as a bin to put out.
 */
import { PickupType } from "@kliko/core"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"

/** What a stream is: a known type, a kerbside collection under the collector's name, or no collection at the address. */
export const Rule = Schema.Union([
  PickupType.KnownPickupTypeKey,
  Schema.Struct({ kerbside: Schema.NonEmptyString }),
  Schema.Literal("SKIP")
])
export type Rule = typeof Rule.Type

/** The type of a stream under an entry's table, or `None` when it is not a collection at the address. */
export const fromName = (table: Readonly<Record<string, Rule>>, name: string): Option.Option<PickupType.PickupType> =>
  Option.match(Record.get(table, name), {
    onNone: () => Option.some(PickupType.PickupType.cases.Unknown.make({ text: name })),
    onSome: (rule) =>
      rule === "SKIP"
        ? Option.none()
        : typeof rule === "string"
        ? Option.some(PickupType.fromKey(rule))
        : Option.some(PickupType.otherKerbside(rule.kerbside))
  })

/** Schedules in `PickupType.Order`: known types in a fixed order, then the others by name. */
export const ScheduleOrder: Order.Order<{ readonly type: PickupType.PickupType }> = Order.mapInput(
  PickupType.Order,
  (schedule) => schedule.type
)
