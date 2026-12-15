/**
 * Reinis's stream ids, mapped onto Kliko's provider-neutral `PickupType`.
 *
 * Each pickup in Reinis's calendar names its stream by id. The ids below are
 * every one seen in the live calendars (December 2026, Nissewaard and Voorne
 * aan Zee), read against Reinis's own site, which names exactly these as its
 * kerbside streams and titles them in its calendar file (see
 * `VERIFICATION.md`, "Waste types"):
 *
 * - `rest` ("Restafval inzameling"): the residual-waste minicontainer.
 * - `gft` ("GFT inzameling"): groente-, fruit- en tuinafval.
 * - `opk` ("OPK / Oud papier inzameling"): oud papier en karton.
 * - `pmd` ("PMD inzameling"): plastic, metal and drinks cartons.
 * - `kerstbomen` ("Kerstbomen inzameling"): the Christmas-tree round in January.
 *
 * Any other id is `Unknown` under its own name ("check with your collector")
 * until someone has looked at it: never a bin to put out.
 */
import { PickupType } from "@kliko/core"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Record from "effect/Record"

/** The type of every stream id seen with days in the live calendars. */
export const rules: Readonly<Record<string, PickupType.KnownPickupTypeKey>> = {
  rest: "GREY",
  gft: "GREEN",
  opk: "PAPER",
  pmd: "PACKAGES",
  kerstbomen: "TREE"
}

/** The type of a stream id: a known one, or `Unknown` under the id itself. */
export const fromStream = (stream: string): PickupType.PickupType =>
  Option.match(Record.get(rules, stream), {
    onNone: () => PickupType.PickupType.cases.Unknown.make({ text: stream }),
    onSome: PickupType.fromKey
  })

/** Schedules in `PickupType.Order`: known types in a fixed order, then the others by name. */
export const ScheduleOrder: Order.Order<{ readonly type: PickupType.PickupType }> = Order.mapInput(
  PickupType.Order,
  (schedule) => schedule.type
)
