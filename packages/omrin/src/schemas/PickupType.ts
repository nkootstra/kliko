/**
 * Omrin's streams, mapped onto Kliko's provider-neutral `PickupType` by the
 * name the calendar gives them and Omrin's note on the stream (its tooltip).
 * Each rule comes from Omrin's own text: the notes, and Omrin's page on
 * separating waste (`www.omrin.nl/zelf-regelen/scheiden`, read 15 December
 * 2026). The notes were surveyed in all 20 municipalities on 15 December 2026.
 *
 * - `Sortibak`: "Plastic, blik, drinkpakken en restafval stop je in je grijze
 *   bak (Sortibak)": residual waste and packaging in one bin.
 * - `Restafval`, and `Restafvalcontainers` ("Zet de grijze container op de
 *   aangegeven datum … aan de weg"): the grey bin where there is no Sortibak.
 * - `Biobak`, `GFT afval` (also written `GFT-afval`, `GFT Afval`), `GFTe afval`
 *   (the Gelderland municipalities' name, GFT with food scraps), and
 *   `Biobak extra route`, an extra round of the same bin: GFT.
 * - `Oud papier en karton`: paper.
 * - `Kerstbomen`: the Christmas-tree round.
 * - `Chemisch afval`, `Klein chemisch afval`: a drop-off at a truck only when
 *   the note says so ("Lever chemisch afval op de aangegeven datum in bij de
 *   inzamelauto in de buurt"). Elsewhere the same name means booking a pickup
 *   at home, or bringing it to a recycling centre: `Unknown`.
 *
 * A stream whose note sends residents to a shared container ("kan in de
 * dichtstbijzijnde verzamelvoorziening", "verzamelcontainer") is never a bin
 * at the door, whatever its name: `Unknown`. (In the survey such streams had
 * no days.) Nor is a stream whose note tells residents to bring it somewhere
 * ("Breng oud papier en karton op de aangegeven datum naar … waar een
 * container … staat", Elburg): a drop-off on the day, `Unknown` under its name.
 *
 * Everything else is `Unknown` under Omrin's name, which Kliko shows as
 * "check with your collector", never as a bin: bulky waste (`Grofvuil`,
 * `Grofvuil aanmelden`, `Grofvuil en elektrische apparaten`,
 * `Elektrische apparaten`), which Omrin collects after the resident books
 * it; garden waste rounds (`Snoeiafval`, `Grof tuinafval en takken`,
 * `Klein tuinafval`, `Klein tuinafval zomer`, `Takken en snoeiafval`);
 * `Textiel`, dated in the Gelderland municipalities; the `BEST-tas` (seen in
 * Leeuwarden); and any name not listed here.
 *
 * **Put-out.** Where the note of a bin at the door says when it goes out,
 * the schedule quotes that sentence as `SameDay` ("Zet de Sortibak op de
 * aangegeven datum voor 7.00 uur aan de weg."), the owner's decision (16 December 2026). Kliko
 * reads no time from it (`earliest` stays empty). A note without such a
 * sentence gives no put-out rule.
 */
import { PickupType, type PutOut } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Record from "effect/Record"

/** A name as compared: in lower case, with hyphens and runs of spaces as one space. */
export const normalize = (name: string): string => name.toLowerCase().replace(/[\s-]+/g, " ").trim()

/** Normalized name to type, for every stream whose meaning Omrin's own text settles. */
export const RULES: Readonly<Record<string, PickupType.KnownPickupTypeKey>> = {
  "sortibak": "GREY_PACKAGES",
  "restafval": "GREY",
  "restafvalcontainers": "GREY",
  "biobak": "GREEN",
  "biobak extra route": "GREEN",
  "gft afval": "GREEN",
  "gfte afval": "GREEN",
  "oud papier en karton": "PAPER",
  "kerstbomen": "TREE"
}

/** Chemical waste: a drop-off at a truck only when the note names the truck. */
const CHEMICAL: ReadonlyArray<string> = ["chemisch afval", "klein chemisch afval"]

/** A note that sends residents to a shared container. */
const SHARED_CONTAINER = /verzamel(?:voorziening|container)/i

/** A note that tells residents to bring the stream somewhere: a sentence that starts "Breng" and says where ("naar"). */
const BRING = /(?:^|[.!?]\s+)Breng\b[^.!?]*?\bnaar\b/

/** The sentence of a note that says when a bin goes out on the day. */
const PUT_OUT = /^(Zet .{1,120}? op de aange(?:ge)?ven datum voor .{1,40}? (?:aan de weg|op de containeraanbiedplaats)\.)/

const unknown = (name: string): PickupType.PickupType => PickupType.PickupType.cases.Unknown.make({ text: name })

/** The type of a stream, from its name and note. A stream no rule covers is `Unknown` under Omrin's name. */
export const fromStream = (stream: { readonly name: string; readonly note: string }): PickupType.PickupType =>
  SHARED_CONTAINER.test(stream.note)
    ? unknown(stream.name)
    : Arr.contains(CHEMICAL, normalize(stream.name))
    ? stream.note.includes("inzamelauto") ? PickupType.MobileDropOff : unknown(stream.name)
    : BRING.test(stream.note)
    ? unknown(stream.name)
    : Option.match(Record.get(RULES, normalize(stream.name)), {
      onNone: () => unknown(stream.name),
      onSome: PickupType.fromKey
    })

/** A stream's put-out rule: the note's own sentence, for a bin at the door; none otherwise. */
export const putOutOf = (type: PickupType.PickupType, note: string): Option.Option<PutOut> =>
  PickupType.isKerbside(type)
    ? Option.map(Option.fromNullishOr(PUT_OUT.exec(note)?.[1]), (instruction): PutOut => ({ from: "SameDay", instruction }))
    : Option.none()

/** Schedules in `PickupType.Order`. */
export const ScheduleOrder: Order.Order<{ readonly type: PickupType.PickupType }> = Order.mapInput(
  PickupType.Order,
  (schedule) => schedule.type
)
