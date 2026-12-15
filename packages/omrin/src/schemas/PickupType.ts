/**
 * Omrin's streams, mapped onto Kliko's provider-neutral `PickupType` by the
 * name the calendar gives them. Each rule comes from Omrin's own text: the
 * note the calendar shows with the stream, and Omrin's page on separating
 * waste (`www.omrin.nl/zelf-regelen/scheiden`, read 15 December 2026).
 *
 * - `Sortibak`: "Plastic, blik, drinkpakken en restafval stop je in je grijze
 *   bak (Sortibak)": residual waste and packaging in one bin.
 * - `Restafval`: the grey bin where there is no Sortibak.
 * - `Biobak`, `GFT afval` (also written `GFT-afval`, `GFT Afval`), `GFTe afval`
 *   (the Gelderland municipalities' name, GFT with food scraps), and
 *   `Biobak extra route`, an extra round of the same bin: GFT.
 * - `Oud papier en karton`: paper.
 * - `Kerstbomen`: the Christmas-tree round.
 * - `Chemisch afval`, `Klein chemisch afval`: "Lever chemisch afval op de
 *   aangegeven datum in bij de inzamelauto in de buurt": a truck you bring
 *   it to, nothing is collected at the door.
 *
 * Everything else is `Unknown` under Omrin's name, which Kliko shows as
 * "check with your collector", never as a bin: bulky waste (`Grofvuil`,
 * `Grofvuil aanmelden`, `Grofvuil en elektrische apparaten`,
 * `Elektrische apparaten`), which Omrin collects after the resident books
 * it; garden waste rounds (`Snoeiafval`, `Grof tuinafval en takken`,
 * `Klein tuinafval`, `Klein tuinafval zomer`, `Takken en snoeiafval`); the
 * emptying of shared containers (`Restafvalcontainers`); `Textiel`, dated in
 * the Gelderland municipalities, whose round Omrin's text does not describe;
 * and any name not listed here.
 */
import { PickupType } from "@kliko/core"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Record from "effect/Record"

/** A name as compared: in lower case, with hyphens and runs of spaces as one space. */
export const normalize = (name: string): string => name.toLowerCase().replace(/[\s-]+/g, " ").trim()

/** Normalized name to type, for every stream whose meaning Omrin's own text settles. */
export const RULES: Readonly<Record<string, PickupType.KnownPickupTypeKey>> = {
  "sortibak": "GREY_PACKAGES",
  "restafval": "GREY",
  "biobak": "GREEN",
  "biobak extra route": "GREEN",
  "gft afval": "GREEN",
  "gfte afval": "GREEN",
  "oud papier en karton": "PAPER",
  "kerstbomen": "TREE",
  "chemisch afval": "MOBILE_DROP_OFF",
  "klein chemisch afval": "MOBILE_DROP_OFF"
}

/** The type of a stream. A name no rule covers is `Unknown` under Omrin's name. */
export const fromName = (name: string): PickupType.PickupType =>
  Option.match(Record.get(RULES, normalize(name)), {
    onNone: () => PickupType.PickupType.cases.Unknown.make({ text: name }),
    onSome: PickupType.fromKey
  })

/** Schedules in `PickupType.Order`. */
export const ScheduleOrder: Order.Order<{ readonly type: PickupType.PickupType }> = Order.mapInput(
  PickupType.Order,
  (schedule) => schedule.type
)
