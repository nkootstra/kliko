/**
 * Rd4 calendar codes, mapped onto Kliko's provider-neutral `PickupType`.
 *
 * Rd4 names every stream by a stable machine code (`residual_waste`, `gft`)
 * and gives no label, so a rule is per code. Each rule below comes from the
 * codes seen in the live calendars (December 2026, all thirteen
 * municipalities) read against the collector's own description of the stream
 * (see `VERIFICATION.md`, "Waste types"):
 *
 * - `best_bag` is the BEST-tas: a bag of books, small electrical appliances,
 *   toys, textiles and small second-hand goods, collected at the door on the
 *   dates in the calendar. A kerbside collection, shown under its own name,
 *   never `TEXTILE` (it is not a textile collection).
 * - `pruning_waste` is never a collection to put out: Rd4 collects pruning
 *   waste "alléén op afspraak", only from residents who booked at least two
 *   working days before the date. Every address sees the dates, few are
 *   collected, so it is `SKIP` and never tells anyone to put branches out.
 * - `textile` (Geul en Maas only) is collected at the door four times a year
 *   in a grey bag (Maastricht and Valkenburg aan de Geul both say so).
 *
 * Any other code is `Unknown` under the code itself: shown as "check with
 * your collector", never as a bin to put out.
 */
import { PickupType } from "@kliko/core"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"

/** What a code is: a known type, a kerbside collection under the collector's name, or no collection at the address. */
export const Rule = Schema.Union([
  PickupType.KnownPickupTypeKey,
  Schema.Struct({ kerbside: Schema.NonEmptyString }),
  Schema.Literal("SKIP")
])
export type Rule = typeof Rule.Type

/** The rule for every code seen in the live calendars. */
export const rules: Readonly<Record<string, Rule>> = {
  residual_waste: "GREY",
  gft: "GREEN",
  paper: "PAPER",
  pmd: "PACKAGES",
  christmas_trees: "TREE",
  textile: "TEXTILE",
  best_bag: { kerbside: "BEST-tas" },
  pruning_waste: "SKIP"
}

/** The type of a code, or `None` when it is not a collection at the address. */
export const fromCode = (code: string): Option.Option<PickupType.PickupType> =>
  Option.match(Record.get(rules, code), {
    onNone: () => Option.some(PickupType.PickupType.cases.Unknown.make({ text: code })),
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
