/**
 * The municipalities Kliko answers for through the Montferland app API, the
 * API behind Gemeente Montferland's own app (built by I-Pulse), which carries
 * the calendar Reinigingsdienst De Liemers collects by.
 *
 * One entry, one host (`Config.API_HOST`). The API takes a postcode, number and
 * suffix and names no municipality, so routing is PDOK's. The entry has its own
 * fraction table (`fractions`, see `schemas/PickupType.ts`) and the
 * collector's own put-out rule per fraction, quoted as published (`putOut`),
 * where it publishes one for every address.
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
  /** What each fraction number means. */
  fractions: Schema.Record(Schema.String, Rule),
  /** The collector's own put-out rule per fraction number, where it publishes one for every address. */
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
    website: "https://www.montferland.info/afvalwijzer",
    verifiedAt: VERIFIED,
    served: [],
    excluded: [
      {
        municipality: m("1955", "Montferland"),
        reason: "The Montferland app lists only each home's next few collections (two to four weeks ahead), while the municipality's " +
          "afvalwijzer publishes the whole of 2027; some homes get no 2027 day from the app (checked 2026-12-17). " +
          "See https://www.montferland.info/afvalwijzer."
      },
      {
        municipality: m("0299", "Zevenaar"),
        reason: "Zevenaar shares the collector, Reinigingsdienst De Liemers, but the Montferland app lists no collections for " +
          "Zevenaar's homes (checked 2026-12-17). See https://www.zevenaar.nl."
      }
    ],
    attribution: "Calendar from the Gemeente Montferland app (Reinigingsdienst De Liemers), read by Kliko with the municipality's permission. " +
      "Kliko is not affiliated with the municipality.",
    fractions: {
      "1": "GREY", // Rest: the black container
      "2": "GREEN", // GFT: the green container
      "3": "PAPER", // Paper: the blue container
      "10": "PACKAGES" // PMD: the orange container
    },
    putOut: {},
    sources: [
      "https://www.montferland.info/afvalwijzer",
      "https://montferlandapp-api-prod.azurewebsites.net/swagger/v1/swagger.json"
    ]
  }
]

/** Every entry, decoded: a typo fails when the module loads. */
export const entries: Registry = Schema.decodeUnknownSync(Registry)(raw)
