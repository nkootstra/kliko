/**
 * The municipalities Kliko answers for through Rd4's calendar platform.
 *
 * One platform, three collectors, as residents know them:
 *
 * - `rd4`: Reinigingsdiensten Rd4, the joint waste service of ten South
 *   Limburg municipalities (its own app and site list them).
 * - `maastricht`: the Gemeente Maastricht, which collects its own waste and
 *   publishes its calendar in the MilieuApp Geul en Maas, run on Rd4's
 *   platform (`mijnafval.maastricht.nl`).
 * - `geulenmaas`: Meerssen and Valkenburg aan de Geul, the other two
 *   municipalities of the MilieuApp Geul en Maas.
 *
 * Rd4's API answers for all thirteen alike and names no municipality, so the
 * split follows what differs: the name residents know, and Maastricht's
 * put-out times. A collector's `putOut` holds the collector's own put-out
 * rule per Rd4 code, quoted as published, only where one code means one way
 * of putting waste out (see `VERIFICATION.md`, "Put-out rules"). A code
 * without one goes out the evening before, which every published rule
 * allows.
 *
 * A municipality is listed under `served` only after the live test proved it
 * (see `VERIFICATION.md`). Decoded with {@link Registry} when this module
 * loads, so a typo fails at startup and in the tests, never per request.
 */
import { Municipality, PlainDate, PutOut } from "@kliko/core"
import * as Schema from "effect/Schema"

const HttpsUrl = Schema.String.check(Schema.isPattern(/^https:\/\/\S+$/, { expected: "an https URL" }))

export const Entry = Schema.Struct({
  /** The collector id: part of every cache key, so never change it. */
  id: Schema.Literals(["rd4", "maastricht", "geulenmaas"]),
  name: Schema.NonEmptyString,
  /** Where residents find the calendar themselves. */
  website: HttpsUrl,
  /** The day the served list was last proven against the live API. */
  verifiedAt: PlainDate.PlainDate,
  served: Schema.NonEmptyArray(Municipality.Municipality),
  excluded: Schema.Array(Municipality.Exclusion),
  /** Shown with every answer: where the calendar comes from. No licence is claimed (see the README). */
  attribution: Schema.NonEmptyString,
  /** The collector's own put-out rule per Rd4 code, where one code means one way of putting waste out. */
  putOut: Schema.Record(Schema.String, PutOut),
  /** Public pages for the municipalities and the put-out rules. */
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

/** Maastricht's put-out times, from its own page (2026-12-13). */
const MAASTRICHT_EVENING = "De avond vóór de ophaaldag vanaf 19.00 uur tot 06.00 uur op de ophaaldag. We starten met ophalen vanaf 06.00 uur."

export const entries: Registry = Schema.decodeSync(Registry)([
  {
    id: "rd4",
    name: "Rd4",
    website: "https://www.rd4.nl/afvalkalender",
    verifiedAt: VERIFIED,
    served: [
      m("1954", "Beekdaelen"),
      m("0899", "Brunssum"),
      m("1903", "Eijsden-Margraten"),
      m("1729", "Gulpen-Wittem"),
      m("0917", "Heerlen"),
      m("0928", "Kerkrade"),
      m("0882", "Landgraaf"),
      m("0965", "Simpelveld"),
      m("0981", "Vaals"),
      m("0986", "Voerendaal")
    ],
    excluded: [],
    attribution: "Calendar from Reinigingsdiensten Rd4 (rd4.nl), read by Kliko. Kliko is not affiliated with Rd4.",
    putOut: {
      best_bag: evening(
        "Zet de BEST-tas uiterlijk om 08.00 uur buiten, in de buurt van je voordeur. De avond ervoor aanbieden mag ook."
      ),
      pmd: evening(
        "Zet de PMD-zak uiterlijk om 8.00 uur duidelijk zichtbaar aan de openbare weg, in de buurt van je eigen voordeur. " +
          "Bied de zak niet eerder dan de avond vóór de inzameling aan."
      ),
      christmas_trees: evening(
        "Leg de kerstboom op de inzameldag uiterlijk om 7.00 uur zichtbaar aan de openbare weg. " +
          "Leg de boom niet eerder dan de avond vóór de inzameling aan de straat."
      )
    },
    sources: [
      "https://rd4.nl/app",
      "https://rd4.nl/inzamelmiddel/best-tas",
      "https://rd4.nl/inzamelmiddel/pmd-zak",
      "https://rd4.nl/inzamelmiddel/kerstboominzameling-huis-aan-huis",
      "https://rd4.nl/ophaalafspraak-snoeiafval"
    ]
  },
  {
    id: "maastricht",
    name: "Gemeente Maastricht",
    website: "https://mijnafval.maastricht.nl/kalender",
    verifiedAt: VERIFIED,
    served: [m("0935", "Maastricht")],
    excluded: [],
    attribution:
      "Calendar from the Gemeente Maastricht's MilieuApp (run by Rd4), read by Kliko. Kliko is not affiliated with either.",
    putOut: {
      // The city centre puts these out on the day itself, the rest of the city the evening before, and the
      // calendar does not say which an address is: never "tonight", with both rules quoted (owner's decision).
      residual_waste: {
        from: "SameDay",
        instruction: `Binnenstad: op de ophaaldag tussen 17.00 en 19.00 uur; we starten met ophalen vanaf 19.00 uur. Andere buurten: ${MAASTRICHT_EVENING}`
      },
      gft: {
        from: "SameDay",
        instruction: `Binnenstad: op de ophaaldag tussen 17.00 en 19.00 uur; we starten met ophalen vanaf 19.00 uur. Andere buurten: ${MAASTRICHT_EVENING}`
      },
      pmd: evening(MAASTRICHT_EVENING, "19:00"),
      paper: evening(`${MAASTRICHT_EVENING} In Jekerdal halen we papier en karton op vrijdagavond vanaf 17.00 uur op.`),
      textile: evening(MAASTRICHT_EVENING, "19:00")
    },
    sources: [
      "https://www.gemeentemaastricht.nl/afval-en-milieu/afvalkalender",
      "https://www.gemeentemaastricht.nl/afval-en-milieu/milieuapp",
      "https://rd4.nl/privacyverklaring"
    ]
  },
  {
    id: "geulenmaas",
    name: "Geul en Maas",
    website: "https://app.geulenmaas.nl/kalender",
    verifiedAt: VERIFIED,
    served: [m("0938", "Meerssen"), m("0994", "Valkenburg aan de Geul")],
    excluded: [],
    attribution: "Calendar from the MilieuApp Geul en Maas (run by Rd4), read by Kliko. Kliko is not affiliated with it.",
    putOut: {},
    sources: [
      "https://www.valkenburg.nl/voor-inwoners-en-ondernemers/afval-en-milieu/afvalkalender",
      "https://www.valkenburg.nl/voor-inwoners-en-ondernemers/afval-en-milieu/inzameling-textiel",
      "https://rd4.nl/privacyverklaring"
    ]
  }
])
