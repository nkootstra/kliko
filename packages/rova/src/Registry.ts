/**
 * The municipalities Kliko answers for through ROVA.
 *
 * ROVA is one company, so it is one collector. The registry records each
 * municipality ROVA collects household waste for, with ROVA's own number for
 * it (`rovaId`, which `/api/address` returns): an address is accepted only if
 * ROVA puts it in a municipality listed under `served`. A municipality is
 * listed there only after the live test proved it (see `VERIFICATION.md`).
 *
 * `upcoming` holds municipalities announced to move to ROVA. They are not
 * routed to ROVA and not counted; the nightly live check samples each one
 * once its date has passed and fails with "due", so it is verified and added
 * (and, for Arnhem, taken off its current collector) instead of forgotten.
 *
 * Decoded with {@link Registry} when this module loads, so a typo fails at
 * startup and in the tests, never per request.
 */
import { Municipality, PlainDate } from "@kliko/core"
import * as Schema from "effect/Schema"

const HttpsUrl = Schema.String.check(Schema.isPattern(/^https:\/\/\S+$/, { expected: "an https URL" }))

/** A municipality with ROVA's own number for it. */
export const RovaMunicipality = Schema.Struct({
  rovaId: Schema.Int,
  municipality: Municipality.Municipality
})
export interface RovaMunicipality extends Schema.Schema.Type<typeof RovaMunicipality> {}

/** A municipality announced to move to ROVA. */
export const Upcoming = Schema.Struct({
  municipality: Municipality.Municipality,
  /** ROVA's number for it, once ROVA lists it (`/api/municipalities`). */
  rovaId: Schema.optionalKey(Schema.Int),
  /** The first day ROVA collects there. */
  from: PlainDate.PlainDate,
  /** Who collects until then. */
  until: Schema.NonEmptyString,
  /** Where the move was announced. */
  source: HttpsUrl
})
export interface Upcoming extends Schema.Schema.Type<typeof Upcoming> {}

export const Registry = Schema.Struct({
  /** The collector id: part of every cache key, so never change it. */
  id: Schema.Literal("rova"),
  name: Schema.NonEmptyString,
  /** Where residents find the calendar themselves. */
  website: HttpsUrl,
  /** The day the served list was last proven against the live API. */
  verifiedAt: PlainDate.PlainDate,
  served: Schema.NonEmptyArray(RovaMunicipality),
  excluded: Schema.Array(Municipality.Exclusion),
  upcoming: Schema.Array(Upcoming),
  /** Public pages that list ROVA's municipalities. */
  sources: Schema.NonEmptyArray(HttpsUrl)
})
export interface Registry extends Schema.Schema.Type<typeof Registry> {}

const m = (code: string, name: string) => ({ code, name })
const r = (rovaId: number, code: string, name: string) => ({ rovaId, municipality: m(code, name) })

export const VERIFIED = "2026-12-12"

/** ROVA's annual report, which lists its municipalities and the announced moves. */
const ANNUAL_REPORT = "https://jaarverslag.rova.nl/jaarverslag-rova-2025/over-rova"

export const registry: Registry = Schema.decodeSync(Registry)({
  id: "rova",
  name: "ROVA",
  website: "https://www.rova.nl/inzamelkalender",
  verifiedAt: VERIFIED,
  served: [
    r(1, "0197", "Aalten"),
    r(2, "0307", "Amersfoort"),
    r(3, "0313", "Bunschoten"),
    r(4, "0148", "Dalfsen"),
    r(22, "1774", "Dinkelland"),
    r(5, "0160", "Hardenberg"),
    r(6, "0244", "Hattem"),
    r(7, "0246", "Heerde"),
    r(10, "1773", "Olst-Wijhe"),
    r(11, "0175", "Ommen"),
    r(12, "1586", "Oost Gelre"),
    r(13, "0177", "Raalte"),
    r(14, "0180", "Staphorst"),
    r(15, "1708", "Steenwijkerland"),
    r(23, "0183", "Tubbergen"),
    r(16, "1700", "Twenterand"),
    r(17, "0184", "Urk"),
    r(18, "1701", "Westerveld"),
    r(19, "0294", "Winterswijk"),
    r(24, "0351", "Woudenberg"),
    r(20, "1896", "Zwartewaterland"),
    r(21, "0193", "Zwolle")
  ],
  excluded: [
    {
      municipality: m("0166", "Kampen"),
      reason:
        "The municipality collects household waste itself; ROVA collects only glass and chemical waste there and runs the GRIP-wagen. Kliko answers for Kampen through MijnAfvalwijzer."
    }
  ],
  upcoming: [
    {
      municipality: m("0327", "Leusden"),
      rovaId: 25,
      from: "2027-01-01",
      until: "Remondis",
      source: "https://www.leusden.nl/rova"
    },
    {
      municipality: m("0310", "De Bilt"),
      rovaId: 26,
      from: "2027-01-01",
      until: "PreZero",
      source: "https://www.debilt.nl/afval-en-groen/afval/afvalinzameling-gaat-naar-rova"
    },
    {
      municipality: m("0202", "Arnhem"),
      from: "2027-07-01",
      until: "PreZero (served by Kliko through Opzet until then)",
      source: "https://jaarverslag.rova.nl/jaarverslag-rova-2025/bestuursverslag/rova-in-het-beheer-van-afval-en-grondstoffen"
    }
  ],
  sources: [ANNUAL_REPORT, "https://www.rova.nl/inzamelkalender"]
})
