/**
 * The municipalities Kliko answers for through DeAfvalApp, the calendar app
 * and site Certus.biz runs for Dutch municipalities (`deafvalapp.nl`).
 *
 * DeAfvalApp is the software, not the collector. Each entry is a collector as
 * residents know it:
 *
 * - `helmond`: Blink collects in Helmond, for the Gemeente Helmond (Helmond's
 *   own pages send residents to DeAfvalApp, and its waste coach is at Blink).
 * - `landvancuijk`: the Gemeente Land van Cuijk's waste service.
 * - `boekel`: Boekel's waste service, run with Land van Cuijk's (one phone
 *   number, shared recycling centres; DeAfvalApp lists the two together). Its
 *   own entry, because Boekel publishes no put-out times of its own.
 * - `maashorst`: the Gemeente Maashorst's calendar.
 *
 * DeAfvalApp's data service takes only a postcode and house number and names
 * no municipality, so routing is PDOK's. Each entry has its own code table
 * (`codes`, see `schemas/PickupType.ts`) and the collector's own put-out rule
 * per code, quoted as published, where it publishes one (`putOut`).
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
  id: Schema.Literals(["helmond", "landvancuijk", "boekel", "maashorst"]),
  name: Schema.NonEmptyString,
  /** Where residents find the calendar themselves. */
  website: HttpsUrl,
  /** The day the served list was last proven against the live service. */
  verifiedAt: PlainDate.PlainDate,
  /** Empty for an entry that only says why a municipality is left out. */
  served: Schema.Array(Municipality.Municipality),
  excluded: Schema.Array(Municipality.Exclusion),
  /** Shown with every answer: where the calendar comes from. No licence is claimed (see the README). */
  attribution: Schema.NonEmptyString,
  /** What each of this deployment's codes means. */
  codes: Schema.Record(Schema.String, Rule),
  /** The collector's own put-out rule per code, where it publishes one. */
  putOut: Schema.Record(Schema.String, PutOut),
  /** Public pages for the municipalities, the streams and the put-out rules. */
  sources: Schema.NonEmptyArray(HttpsUrl)
})
export interface Entry extends Schema.Schema.Type<typeof Entry> {}

export const Registry = Schema.NonEmptyArray(Entry)
export type Registry = typeof Registry.Type

const m = (code: string, name: string) => ({ code, name })

export const VERIFIED = "2026-12-13"

/** Out from the evening before; `earliest` only when the text states one time for everyone. */
const evening = (instruction: string, earliest?: string) => ({
  from: "EveningBefore" as const,
  instruction,
  ...(earliest === undefined ? {} : { earliest })
})

const credit = (collector: string) =>
  `Calendar from DeAfvalApp (deafvalapp.nl, by Certus.biz), for ${collector}, read by Kliko. ` +
  "Kliko is not affiliated with DeAfvalApp, Certus.biz or the municipality."

/** Land van Cuijk's put-out rule for everything collected at home (GFT+E, PMD, paper, residual waste), 2026-12-13. */
const LAND_VAN_CUIJK = "Op de dag van inzameling vóór 7.00 uur, of op de avond voor de inzameldag op zijn vroegst ná 22.00 uur."

/** The codes Land van Cuijk's and Boekel's calendars share, with the names DeAfvalApp's export gives them. */
const LAND_VAN_CUIJK_CODES = {
  ZAK_BLAUW: "GREY", // "Restafval"
  GFT: "GREEN", // "GFT+E": Groente- fruit- en tuinafval en Etensresten
  PBP: "PACKAGES", // "PMD": Plastic verpakkingen, metalen en drinkpakken
  PAPIER: "PAPER", // "Papier/Karton"
  KERSTBOOM: "TREE" // "Kerstboom"
} as const

const raw = [
  {
    id: "helmond",
    name: "Blink",
    website: "https://www.deafvalapp.nl/calendar/kalender_start.jsp",
    verifiedAt: VERIFIED,
    served: [m("0794", "Helmond")],
    excluded: [],
    attribution: credit("Blink and the Gemeente Helmond"),
    codes: {
      REST: "GREY", // "Rest": the grey container
      GFT: "GREEN", // "GFT"
      PMD: "PACKAGES", // "Plastic en Metalen verpakkingen (blik) en Drankenkartons"
      PAPIER: "PAPER", // "Papier"
      KERSTBOOM: "TREE" // "Kerstboom"
    },
    putOut: {
      PMD: evening("Zet de PMD-zak op de inzameldag vóór 7.30 uur aan straat. U mag de zak ook de avond ervoor vanaf 22.00 uur buiten zetten.", "22:00")
    },
    sources: [
      "https://www.helmond.nl/afvalapp",
      "https://www.helmond.nl/afval-scheiden",
      "https://www.helmond.nl/1/afval/proef-restafval"
    ]
  },
  {
    id: "landvancuijk",
    name: "Gemeente Land van Cuijk",
    website: "https://www.gemeentelandvancuijk.nl/deafvalapp",
    verifiedAt: VERIFIED,
    served: [m("1982", "Land van Cuijk")],
    excluded: [],
    attribution: credit("the Gemeente Land van Cuijk"),
    codes: LAND_VAN_CUIJK_CODES,
    putOut: {
      ZAK_BLAUW: evening(LAND_VAN_CUIJK, "22:00"),
      GFT: evening(LAND_VAN_CUIJK, "22:00"),
      PBP: evening(LAND_VAN_CUIJK, "22:00"),
      PAPIER: evening(LAND_VAN_CUIJK, "22:00")
    },
    sources: [
      "https://www.gemeentelandvancuijk.nl/deafvalapp",
      "https://www.gemeentelandvancuijk.nl/afvalinzameling",
      "https://www.gemeentelandvancuijk.nl/nieuws/2026/12/03/inzameldagen-afval-2027-bekend"
    ]
  },
  {
    id: "boekel",
    name: "Gemeente Boekel",
    website: "https://www.boekel.nl/inwoners-en-ondernemers/afval-en-milieu/afvalkalender/",
    verifiedAt: VERIFIED,
    served: [m("0755", "Boekel")],
    excluded: [],
    attribution: credit("the Gemeente Boekel"),
    codes: LAND_VAN_CUIJK_CODES,
    putOut: {},
    sources: [
      "https://www.boekel.nl/inwoners-en-ondernemers/afval-en-milieu/afvalkalender/",
      "https://www.boekel.nl/inwoners-en-ondernemers/afval-en-milieu/afvalinzameling/"
    ]
  },
  {
    id: "maashorst",
    name: "Gemeente Maashorst",
    website: "https://www.gemeentemaashorst.nl/inwoners/afval/afvalkalender/",
    verifiedAt: "2026-12-22",
    served: [m("1991", "Maashorst")],
    excluded: [],
    attribution: credit("the Gemeente Maashorst"),
    codes: {
      REST: "GREY",
      GFT: "GREEN",
      PBD: "PACKAGES",
      PAPIER: "PAPER",
      // The export calls this round "Emmer" in Maashorst.
      SNOEIAFVAL: { kerbside: "Keukenemmer" },
      REPAIR: "SKIP",
      COMPOST: "SKIP"
    },
    putOut: {
      REST: { from: "SameDay", instruction: "Zet de container op de ophaaldag vóór 07:30 uur aan de straat." },
      GFT: { from: "SameDay", instruction: "Bied je afval op de inzameldag op z'n laatst om 7.30 uur aan." },
      SNOEIAFVAL: { from: "SameDay", instruction: "De keukenemmer zet je naast de ondergrondse restafvalcontainer." }
    },
    sources: [
      "https://www.gemeentemaashorst.nl/inwoners/afval/afvalkalender/",
      "https://www.gemeentemaashorst.nl/inwoners/afval/afvalsoorten/restafval/",
      "https://www.gemeentemaashorst.nl/inwoners/afval/afvalsoorten/gfte/",
      "https://www.gemeentemaashorst.nl/inwoners/afval/afvalsoorten/plastic/",
      "https://www.gemeentemaashorst.nl/inwoners/afval/afvalsoorten/oud-papier/"
    ]
  }
]

/** Every entry, decoded: a typo fails when the module loads. */
export const entries: Registry = Schema.decodeUnknownSync(Registry)(raw)
