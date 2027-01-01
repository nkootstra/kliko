/**
 * The municipalities Kliko answers for through ROVA.
 *
 * ROVA is one company, so it is one collector. The registry records each
 * municipality ROVA collects household waste for, with ROVA's own number for
 * it (`rovaId`, which `/api/address` returns): an address is accepted only if
 * ROVA puts it in a municipality listed under `served`. A municipality is
 * listed there only after the live test proved it (see `VERIFICATION.md`).
 *
 * `starts` dates a served municipality ROVA takes over (see `Collector.Start`
 * in the core): ROVA answers for its addresses already, but none of its days
 * before `firstDay` are shown, and answers before then name the collector
 * outside Kliko that collects until then (`previous`). When a collector in
 * Kliko serves the municipality until then, it hands it over the day before
 * and `previous` is left out.
 *
 * `upcoming` holds municipalities announced to move to ROVA that ROVA cannot
 * answer for yet. They are not routed to ROVA and not counted; the nightly
 * live check fails with "due" once ROVA lists one or its date has passed, so
 * it is verified and moved to `served` and `starts` instead of forgotten.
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

/**
 * A served municipality ROVA takes over on a known date: none of its days
 * before `firstDay` are shown.
 */
export const Start = Schema.Struct({
  municipality: Municipality.Municipality,
  /** The first day ROVA collects there. */
  firstDay: PlainDate.PlainDate,
  /** Who collects until then, when no collector in Kliko does, and where residents find its calendar. */
  previous: Schema.optionalKey(Schema.Struct({
    collector: Schema.NonEmptyString,
    website: HttpsUrl
  }))
})
export interface Start extends Schema.Schema.Type<typeof Start> {}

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
  /** Served municipalities ROVA takes over on a known date. */
  starts: Schema.Array(Start),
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
    r(25, "0327", "Leusden"),
    r(10, "1773", "Olst-Wijhe"),
    r(11, "0175", "Ommen"),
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
      municipality: m("1586", "Oost Gelre"),
      reason:
        "ROVA refused Oost Gelre addresses on 18 December 2026 (adres_niet_in_werkgebied). The address service has worked again since 22 December, but one sampled home's calendar was refused that day, and one address lookup failed on 24 December. Kliko leaves Oost Gelre out until ROVA answers for it again without these errors. Check https://www.rova.nl/inzamelkalender."
    },
    {
      municipality: m("0166", "Kampen"),
      reason:
        "The municipality collects household waste itself; ROVA collects only glass and chemical waste there and runs the GRIP-wagen. Kliko answers for Kampen through MijnAfvalwijzer."
    }
  ],
  // Announced at https://www.leusden.nl/rova; until then Leusden's calendar is on Mijn Afvalwijzer (Remondis collects).
  starts: [
    {
      municipality: m("0327", "Leusden"),
      firstDay: "2027-01-01",
      previous: { collector: "Remondis", website: "https://www.leusden.nl/afval/afvalkalender-mijn-afvalwijzer" }
    }
  ],
  upcoming: [
    // Served with a dated start until 18 December 2026, when the owner moved it back here (as Leusden on
    // 15 December): ROVA knows homes in De Bilt it has published no 2027 day for (see VERIFICATION.md, "De Bilt").
    // Announced at the source below, which points residents to Mijn Afvalwijzer for PreZero's calendar until then.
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
