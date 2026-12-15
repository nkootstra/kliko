/**
 * What an event's `SUMMARY` means. The names are each municipality's own, so
 * every registry entry has its own table, read from the municipality's own
 * description of each stream (its result page names the bin and what goes
 * in it; see `VERIFICATION.md`). Matched case-insensitively after trimming:
 * the result page writes "Groene Container" where the file says "Groene
 * container".
 *
 * A name an entry's table does not list is `Unknown` under the name itself:
 * shown as "check with your collector", never as a bin to put out.
 */
import { PickupType } from "@kliko/core"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"

/** What a name is: a known type, a kerbside collection under the municipality's name, or no collection at the address. */
export const Rule = Schema.Union([
  PickupType.KnownPickupTypeKey,
  Schema.Struct({ kerbside: Schema.NonEmptyString }),
  Schema.Literal("SKIP")
])
export type Rule = typeof Rule.Type

/** The key a name is looked up under: trimmed, lowercase. */
export const labelKey = (summary: string): string => summary.trim().toLowerCase()

/** The type of a name under an entry's table, or `None` when it is not a collection at the address. */
export const fromLabel = (rules: Readonly<Record<string, Rule>>, summary: string): Option.Option<PickupType.PickupType> =>
  Option.match(Record.get(rules, labelKey(summary)), {
    onNone: () => Option.some(PickupType.PickupType.cases.Unknown.make({ text: summary.trim() })),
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
