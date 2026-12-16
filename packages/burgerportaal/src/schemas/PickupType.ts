/**
 * What a BurgerPortaal stream code (`fraction`) means. The codes are each
 * organisation's own (Utrecht's `GFT`, Breda's `GFT+E`, BAT's `REST-GFTe` for
 * one compartment of a two-compartment bin), so every registry entry has its
 * own table, read from the collector's own description of each stream (see
 * `VERIFICATION.md`).
 *
 * A code an entry's table does not list is `Unknown` under the code itself:
 * shown as "check with your collector", never as a bin to put out. A code the
 * collector names but does not describe can carry its own label
 * (`{ unverified: "…" }`): still "check with your collector", under that label.
 * `SKIP` marks a code that is not a collection at the address and is left out.
 */
import { PickupType } from "@kliko/core"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"

/**
 * What a code is: a known type, a kerbside collection under the collector's name, an unverified collection
 * under the collector's own label, or no collection at the address.
 */
export const Rule = Schema.Union([
  PickupType.KnownPickupTypeKey,
  Schema.Struct({ kerbside: Schema.NonEmptyString }),
  Schema.Struct({ unverified: Schema.NonEmptyString }),
  Schema.Literal("SKIP")
])
export type Rule = typeof Rule.Type

/** The type of a code under an entry's table, or `None` when it is not a collection at the address. */
export const fromCode = (rules: Readonly<Record<string, Rule>>, code: string): Option.Option<PickupType.PickupType> =>
  Option.match(Record.get(rules, code), {
    onNone: () => Option.some(PickupType.PickupType.cases.Unknown.make({ text: code })),
    onSome: (rule) =>
      rule === "SKIP"
        ? Option.none()
        : typeof rule === "string"
        ? Option.some(PickupType.fromKey(rule))
        : "kerbside" in rule
        ? Option.some(PickupType.otherKerbside(rule.kerbside))
        : Option.some(PickupType.PickupType.cases.Unknown.make({ text: rule.unverified }))
  })

/** Schedules in `PickupType.Order`: known types in a fixed order, then the others by name. */
export const ScheduleOrder: Order.Order<{ readonly type: PickupType.PickupType }> = Order.mapInput(
  PickupType.Order,
  (schedule) => schedule.type
)
