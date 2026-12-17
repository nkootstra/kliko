/**
 * What a stream name on Montferland's printable calendar means. The registry
 * entry's table maps the names the afvalwijzer prints (`Restafval`,
 * `GFT afval`, `Papier`, `PMD`), read from the municipality's own description
 * of each stream (see `VERIFICATION.md`).
 *
 * A name the table does not list is `Unknown` under its own name: shown as
 * "check with your collector", never as a bin to put out.
 */
import { PickupType } from "@kliko/core"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"

/** What a name is: a known type, a kerbside collection under the collector's name, or no collection at the address. */
export const Rule = Schema.Union([
  PickupType.KnownPickupTypeKey,
  Schema.Struct({ kerbside: Schema.NonEmptyString }),
  Schema.Literal("SKIP")
])
export type Rule = typeof Rule.Type

/** The type of a printed name under an entry's table, or `None` when it is not a collection at the address. */
export const fromName = (rules: Readonly<Record<string, Rule>>, name: string): Option.Option<PickupType.PickupType> =>
  Option.match(Record.get(rules, name), {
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
