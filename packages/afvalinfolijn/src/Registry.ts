/**
 * The municipalities Kliko answers for through GSD's Afvalinfolijn platform.
 *
 * One API (`api.afvalinfolijn.nl`) behind two apps: Afvalinfolijn (Bergen
 * (L), among others) and Afvalinzicht (Oosterhout). Each municipality is its
 * own entry on GSD's platform (`municipalityId`, GSD's `adm_id`), with its own
 * stream names and ids, so each is its own collector here, pinned to its id:
 * an address the API places in another municipality is never answered for.
 *
 * A collector's `streams` maps the stream names its calendar shows onto
 * Kliko's types; its `putOut` holds the municipality's own put-out rule per
 * stream name, quoted as published, only where the municipality publishes
 * one (see `VERIFICATION.md`, "Put-out rules").
 *
 * An entry that serves nothing (Landsmeer) only says why Kliko leaves its
 * municipality out; it is never asked about an address.
 *
 * A municipality is listed under `served` only after the live test proved it
 * (see `VERIFICATION.md`). Decoded with {@link Registry} when this module
 * loads, so a typo fails at startup and in the tests, never per request.
 */
import { Municipality, PlainDate, PutOut } from "@kliko/core"
import * as Schema from "effect/Schema"
import { Rule } from "./schemas/PickupType.ts"

const HttpsUrl = Schema.String.check(Schema.isPattern(/^https:\/\/\S+$/, { expected: "an https URL" }))

export const Entry = Schema.Struct({
  /** The collector id: part of every cache key, so never change it. */
  id: Schema.Literals(["bergenlimburg", "oosterhout", "landsmeer"]),
  name: Schema.NonEmptyString,
  /** Where residents find the calendar themselves. */
  website: HttpsUrl,
  /** The day the served list was last proven against the live API. */
  verifiedAt: PlainDate.PlainDate,
  /** GSD's id for the municipality (`adm_id`): the only one whose addresses this collector answers for. */
  municipalityId: Schema.Int,
  served: Schema.Array(Municipality.Municipality),
  excluded: Schema.Array(Municipality.Exclusion),
  /** Shown with every answer: where the calendar comes from. No licence is claimed (see the README). */
  attribution: Schema.NonEmptyString,
  /** What each stream name in this municipality's calendar is. */
  streams: Schema.Record(Schema.String, Rule),
  /** The municipality's own put-out rule per stream name, where it publishes one. */
  putOut: Schema.Record(Schema.String, PutOut),
  /** Public pages for the calendar, the streams and the put-out rules. */
  sources: Schema.NonEmptyArray(HttpsUrl)
})
export interface Entry extends Schema.Schema.Type<typeof Entry> {}

export const Registry = Schema.NonEmptyArray(Entry)
export type Registry = typeof Registry.Type

const m = (code: string, name: string) => ({ code, name })

export const VERIFIED = "2026-12-14"

/** Bergen (L)'s rule for its grey and green containers, from `bergen.nl/afvalsoorten` (2026-12-14). */
const BERGEN_CONTAINER =
  "Plaats uw container aan de weg met gesloten deksel en de handvatten naar de straatzijde, zodat de medewerkers de container gemakkelijk kunnen aanpakken. " +
  "In de maanden juli en augustus start de inzameling om 6.30 uur. In de overige maanden om 7.30 uur."

export const entries: Registry = Schema.decodeSync(Registry)([
  {
    id: "bergenlimburg",
    name: "Gemeente Bergen (L)",
    website: "https://bergen.afvalinfolijn.nl",
    verifiedAt: VERIFIED,
    municipalityId: 42,
    served: [m("0893", "Bergen (L)")],
    excluded: [],
    attribution:
      "Calendar from the Afvalinfolijn of the Gemeente Bergen (L), run by GSD ICT-Services, read by Kliko. Kliko is not affiliated with either.",
    streams: {
      Restafval: "GREY",
      "GFT+E afval": "GREEN",
      "PMD afval": "PACKAGES",
      // Collected at the door until 31 December 2026; from 2027 only in drop-off containers, and the calendar has no days for it.
      "Oud papier": "PAPER",
      // Once a year (June) at stops in the municipality, where residents bring it: "op standplaatsen in de gemeente".
      KCA: "MOBILE_DROP_OFF"
    },
    putOut: {
      // The collection starts at 7.30 (6.30 in July and August), early, and no Bergen (L) text says "on the day":
      // out the evening before, with the text quoted (the owner's decision, 14 December 2026). No earliest time.
      Restafval: { from: "EveningBefore", instruction: BERGEN_CONTAINER },
      "GFT+E afval": { from: "EveningBefore", instruction: BERGEN_CONTAINER }
    },
    sources: [
      "https://www.bergen.nl/afvalkalender",
      "https://www.bergen.nl/afval-infolijn",
      "https://www.bergen.nl/afvalsoorten",
      "https://www.bergen.nl/afval"
    ]
  },
  {
    id: "oosterhout",
    name: "Gemeente Oosterhout",
    website: "https://afvalinzicht.nl",
    verifiedAt: VERIFIED,
    municipalityId: 57,
    served: [m("0826", "Oosterhout")],
    excluded: [],
    attribution:
      "Calendar from the Gemeente Oosterhout's Afvalinzicht, run by GSD ICT-Services, read by Kliko. Kliko is not affiliated with either.",
    streams: {
      "Fijn huishoudelijk restafval": "GREY",
      "Groente, fruit en tuinafval": "GREEN",
      "Plastic, Blik en Drankenkartons": "PACKAGES",
      Papier: "PAPER",
      Kerstbomen: "TREE"
    },
    putOut: {
      Kerstbomen: { from: "SameDay", instruction: "Leg uw kerstboom op de inzameldag vóór 07.30 uur aan de straat." }
    },
    sources: [
      "https://www.oosterhout.nl/afval/ophaaldagen-afval",
      "https://www.oosterhout.nl/afval/container",
      "https://www.oosterhout.nl/nieuws/nieuwsberichten/nieuwsbericht/aangepaste-openingstijden-en-afvalinzameling-rond-de-feestdagen"
    ]
  },
  {
    id: "landsmeer",
    name: "Gemeente Landsmeer",
    website: "https://landsmeer.afvalinfolijn.nl",
    verifiedAt: VERIFIED,
    municipalityId: 38,
    served: [],
    excluded: [{
      municipality: m("0415", "Landsmeer"),
      reason: "2027 not yet published (checked 14 Dec 2026). See https://publieksbalie.landsmeer.nl/producten/afvalkalender."
    }],
    attribution:
      "Calendar from the Afvalinfolijn of the Gemeente Landsmeer, run by GSD ICT-Services, read by Kliko. Kliko is not affiliated with either.",
    streams: {},
    putOut: {},
    sources: ["https://publieksbalie.landsmeer.nl/producten/afvalkalender", "https://www.landsmeer.nl/inwoners/wonen_en_verhuizen/afval"]
  }
])
