/**
 * The municipalities Kliko answers for through Montferland's digital
 * afvalwijzer (`montferland.afvalwijzer.net`, GSD ICT-Services), the calendar
 * Reinigingsdienst De Liemers collects Montferland's waste by.
 *
 * Zevenaar shares the collector (Reinigingsdienst De Liemers) but not the
 * calendar: the site knows Zevenaar's addresses and lists no day for them
 * (17 December 2026). It is not listed here, where its residents would be
 * told the Gemeente Montferland collects there; Kliko serves it through
 * MijnAfvalwijzer, where its calendar is (18 December 2026).
 *
 * One entry, one host (`Config.HOST`). The site takes a postcode, number and
 * suffix and names no municipality, so routing is PDOK's. The entry has its
 * own table of the names the printable calendar uses (`names`, see
 * `schemas/PickupType.ts`) and the collector's own put-out rule per name,
 * quoted as published (`putOut`), where it publishes one for every address.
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
  id: Schema.Literals(["montferland"]),
  name: Schema.NonEmptyString,
  /** Where residents find the calendar themselves. */
  website: HttpsUrl,
  /** The day the served list was last proven against the live service. */
  verifiedAt: PlainDate.PlainDate,
  served: Schema.Array(Municipality.Municipality),
  excluded: Schema.Array(Municipality.Exclusion),
  /** Shown with every answer: where the calendar comes from. */
  attribution: Schema.NonEmptyString,
  /** What each name on the printable calendar means. */
  names: Schema.Record(Schema.String, Rule),
  /** The collector's own put-out rule per name, where it publishes one for every address. */
  putOut: Schema.Record(Schema.String, PutOut),
  /** Public pages for the municipality, the streams and the put-out rules. */
  sources: Schema.NonEmptyArray(HttpsUrl)
})
export interface Entry extends Schema.Schema.Type<typeof Entry> {}

export const Registry = Schema.NonEmptyArray(Entry)
export type Registry = typeof Registry.Type

const m = (code: string, name: string) => ({ code, name })

export const VERIFIED = "2026-12-17"

const raw = [
  {
    id: "montferland",
    name: "Gemeente Montferland",
    website: "https://montferland.afvalwijzer.net",
    verifiedAt: VERIFIED,
    served: [],
    excluded: [
      {
        municipality: m("1955", "Montferland"),
        reason: "Montferland's afvalwijzer lists paper (oud papier) in 2027 only through February for most homes, while 2026 has paper " +
          "every month (checked 2026-12-17). The municipality says the year's paper overview is not complete for every address yet " +
          "and expects it complete in the last week of January 2027. Kliko serves a municipality once next year is published in full, " +
          "and checks again from 1 February 2027. Before it is served, the owner also decides how the real addresses the afvalwijzer " +
          "refuses (about 1 in 6 sampled homes) are answered: as not listed, confirmed through PDOK, or as not found. " +
          "See https://montferland.afvalwijzer.net."
      }
    ],
    attribution: "Calendar from the Gemeente Montferland's afvalwijzer (Reinigingsdienst De Liemers), read by Kliko with the municipality's " +
      "permission. Kliko is not affiliated with the municipality.",
    names: {
      Restafval: "GREY", // the black container
      "GFT afval": "GREEN", // the green container
      Papier: "PAPER", // the blue container
      PMD: "PACKAGES" // the orange container
    },
    putOut: {},
    sources: [
      "https://www.montferland.info/afval",
      "https://montferland.afvalwijzer.net/introductie.aspx"
    ]
  }
]

/** Every entry, decoded: a typo fails when the module loads. */
export const entries: Registry = Schema.decodeUnknownSync(Registry)(raw)
