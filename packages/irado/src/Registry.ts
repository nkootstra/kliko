/**
 * The municipalities Kliko answers for through Irado's calendar.
 *
 * Irado collects household waste for Capelle aan den IJssel, Schiedam and
 * Vlaardingen, and answers for all three alike through one endpoint that names
 * no municipality. Capelle aan den IJssel is left out: in the live test no
 * random home there had a calendar (most use neighbourhood containers), so no
 * home with pickups could be checked against Irado's website. The split into one entry per municipality follows what
 * differs: Irado's put-out rules. Each entry is named Irado, as residents know
 * it.
 *
 * `putOut` holds Irado's own rule per stream name, quoted as published, only
 * where Irado states one for that municipality (see `VERIFICATION.md`,
 * "Put-out rules"). A stream without one goes out the evening before, as
 * residents expect; Irado publishes no time for it.
 *
 * Voorne aan Zee is not listed, not even as left out: Irado only cleans the
 * public space there and collects no household waste (Reinis does), so "Irado collects in
 * Voorne aan Zee" (how a left-out municipality is answered) would be untrue.
 * Kliko answers it as not covered (see `VERIFICATION.md`).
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
  id: Schema.Literals(["irado-schiedam", "irado-vlaardingen"]),
  name: Schema.NonEmptyString,
  /** Where residents find the calendar themselves. */
  website: HttpsUrl,
  /** The day the served list was last proven against the live API. */
  verifiedAt: PlainDate.PlainDate,
  served: Schema.NonEmptyArray(Municipality.Municipality),
  excluded: Schema.Array(Municipality.Exclusion),
  /** Shown with every answer: where the calendar comes from. No licence is claimed (see the README). */
  attribution: Schema.NonEmptyString,
  /** Irado's own put-out rule per stream name, for this municipality. */
  putOut: Schema.Record(Schema.String, PutOut),
  /** Irado's public pages for the municipality and its put-out rules. */
  sources: Schema.NonEmptyArray(HttpsUrl)
})
export interface Entry extends Schema.Schema.Type<typeof Entry> {}

export const Registry = Schema.NonEmptyArray(Entry)
export type Registry = typeof Registry.Type

const m = (code: string, name: string) => ({ code, name })

export const VERIFIED = "2026-12-14"

const WEBSITE = "https://www.irado.nl/afvalkalender"

const ATTRIBUTION = "Calendar from Irado (irado.nl), read by Kliko. Kliko is not affiliated with Irado."

/** Vlaardingen, every minicontainer (`/vlaardingen/afvalwijzer`, 14 December 2026). */
const VLAARDINGEN_MINICONTAINER = "Zet de minicontainer(s) op de ophaaldag tussen 6.00 en 7.30 uur ’s ochtends aan de stoeprand of op de verzamelplaats."

export const entries: Registry = Schema.decodeSync(Registry)([
  {
    id: "irado-schiedam",
    name: "Irado",
    website: WEBSITE,
    verifiedAt: VERIFIED,
    served: [m("0606", "Schiedam")],
    excluded: [{
      municipality: m("0502", "Capelle aan den IJssel"),
      reason: "Not yet proven: many homes in Capelle aan den IJssel use neighbourhood containers, and in " +
        "Kliko's check (14 December 2026) none of 32 random homes had a calendar, so none with pickups could be " +
        "compared with Irado's website. See https://www.irado.nl/afvalkalender."
    }],
    attribution: ATTRIBUTION,
    // None: in Sveaparken, Woudhoek, Vlinderhoven, Gaarden and Schiedam West schools and associations
    // empty the paper kliko in the evening, elsewhere Irado does in the morning, and the calendar does
    // not say which an address is. Irado publishes no time for residual waste or GFT.
    putOut: {},
    sources: [
      "https://www.irado.nl/schiedam/afvalsoorten/oud-papier",
      "https://www.irado.nl/schiedam/afvalsoorten/restafval",
      "https://www.irado.nl/schiedam/afvalsoorten/groente-fruit-tuinafval-en-etensresten"
    ]
  },
  {
    id: "irado-vlaardingen",
    name: "Irado",
    website: WEBSITE,
    verifiedAt: VERIFIED,
    served: [m("0622", "Vlaardingen")],
    excluded: [],
    attribution: ATTRIBUTION,
    putOut: {
      gft: { from: "SameDay", instruction: VLAARDINGEN_MINICONTAINER, earliest: "06:00" },
      papier: { from: "SameDay", instruction: VLAARDINGEN_MINICONTAINER, earliest: "06:00" }
    },
    sources: [
      "https://www.irado.nl/vlaardingen/afvalwijzer",
      "https://www.irado.nl/vlaardingen/afvalsoorten/oud-papier",
      "https://www.irado.nl/vlaardingen/afvalsoorten/groente-fruit-tuinafval-en-etensresten"
    ]
  }
])
