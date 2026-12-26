/**
 * The municipalities Kliko answers for through Omrin.
 *
 * Omrin (Afvalsturing Friesland N.V. and N.V. Fryslân Miljeu) is one company
 * with one calendar on its own site, so it is one collector. Omrin's form
 * names no municipality, so routing is PDOK's: an address is asked of Omrin
 * only in a municipality listed under `served`, and a municipality is listed
 * there only after the live test proved it (see `VERIFICATION.md`).
 *
 * Decoded with {@link Registry} when this module loads, so a typo fails at
 * startup and in the tests, never per request.
 */
import { Municipality, PlainDate } from "@kliko/core"
import * as Schema from "effect/Schema"

const HttpsUrl = Schema.String.check(Schema.isPattern(/^https:\/\/\S+$/, { expected: "an https URL" }))

export const Registry = Schema.Struct({
  /** The collector id: part of every cache key, so never change it. */
  id: Schema.Literal("omrin"),
  name: Schema.NonEmptyString,
  /** Where residents find the calendar themselves. */
  website: HttpsUrl,
  /** The day the served list was last proven against the live site. */
  verifiedAt: PlainDate.PlainDate,
  served: Schema.Array(Municipality.Municipality),
  excluded: Schema.Array(Municipality.Exclusion),
  /**
   * A stream Omrin's calendar for `year` leaves out for some homes in a town, though the municipality does not say
   * its collection ends for them. Such a home gets it as a collection without further days (`no_further_days`),
   * never silence. By town, as Omrin's lookup names no municipality: only a town of that name alone.
   */
  leftOut: Schema.Array(Schema.Struct({
    town: Schema.NonEmptyString,
    stream: Schema.NonEmptyString,
    year: Schema.Int
  })),
  /** Shown with every answer: where the calendar comes from. No licence is claimed (see the README). */
  attribution: Schema.NonEmptyString,
  /** Public pages that list Omrin's municipalities. */
  sources: Schema.NonEmptyArray(HttpsUrl)
})
export interface Registry extends Schema.Schema.Type<typeof Registry> {}

const m = (code: string, name: string) => ({ code, name })

export const VERIFIED = "2026-12-21"

/** Why a municipality Omrin collects in is not answered yet. */
export const NOT_YET_PROVEN = "Omrin collects here, but Kliko's live check has not proven its calendar yet"

const unproven = (code: string, name: string) => ({ municipality: m(code, name), reason: NOT_YET_PROVEN })

export const registry: Registry = Schema.decodeSync(Registry)({
  id: "omrin",
  name: "Omrin",
  website: "https://www.omrin.nl/zelf-regelen/afvalkalender",
  verifiedAt: VERIFIED,
  // Admitted by the live test at 30 compared homes each (counts in `VERIFICATION.md`, "Admission: Friesland", "Admission: Groningen" and "Admission: Gelderland").
  served: [
    m("0059", "Achtkarspelen"),
    m("0060", "Ameland"),
    m("0072", "Harlingen"),
    m("0074", "Heerenveen"),
    m("0080", "Leeuwarden"),
    m("0085", "Ooststellingwerf"),
    m("0086", "Opsterland"),
    m("0098", "Weststellingwerf"),
    m("0230", "Elburg"),
    m("0233", "Ermelo"),
    m("0269", "Oldebroek"),
    m("0302", "Nunspeet"),
    m("0737", "Tytsjerksteradiel"),
    m("0765", "Pekela"),
    m("1949", "Waadhoeke"),
    m("1950", "Westerwolde"),
    m("1966", "Het Hogeland"),
    m("1979", "Eemsdelta")
  ],
  // Every municipality whose addresses Omrin's lookup knew in the December 2026 survey (counts in `VERIFICATION.md`).
  excluded: [
    {
      municipality: m("0088", "Schiermonnikoog"),
      reason:
        "On Schiermonnikoog, household waste goes into underground containers that open with a tag, and volunteers " +
        "collect paper once a month. Omrin's calendar listed no collection days for any of 30 sampled homes on " +
        "19 December 2026, and Omrin's printable calendar agrees, so Kliko has no calendar to read there. " +
        "See https://www.schiermonnikoog.nl/afval-huishoudelijk-afval, or ask the Gemeente Schiermonnikoog."
    },
    {
      municipality: m("0093", "Terschelling"),
      reason:
        "Omrin has not dated 2027 for every Terschelling home yet (7 of 30 sampled homes on 19 December 2026); Kliko leaves it out until it has, and rechecks in January 2027. See https://www.omrin.nl/zelf-regelen/afvalkalender."
    },
    unproven("0243", "Harderwijk")
  ],
  // Flats may keep putting out loose paper in 2027 (ermelo.nl, read 23 December 2026), but some have no paper in
  // Omrin's 2027 calendar. The owner's decision (23 December 2026); see `VERIFICATION.md`, "Ermelo's paper in 2027".
  leftOut: [{
    town: "Ermelo",
    stream: "Oud papier en karton",
    year: 2027
  }],
  attribution: "Calendar from Omrin (omrin.nl), read by Kliko. Kliko is not affiliated with Omrin or the municipality.",
  sources: [
    "https://www.omrin.nl/zelf-regelen/afvalkalender",
    "https://www.omrin.nl/zelf-regelen/kerstbomen"
  ]
})
