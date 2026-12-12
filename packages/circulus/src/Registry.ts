/**
 * The municipalities Kliko answers for through Circulus.
 *
 * Circulus is one company with one calendar site, so it is one collector. The
 * registry records each municipality Circulus collects household waste for,
 * with Circulus's own number for it (`circulusId`, which the calendar page
 * gives as `data-municipality-id`): an address is accepted only if Circulus
 * puts it in a municipality listed under `served`. A municipality is listed
 * there only after the live test proved it (see `VERIFICATION.md`).
 *
 * Decoded with {@link Registry} when this module loads, so a typo fails at
 * startup and in the tests, never per request.
 */
import { Municipality, PlainDate } from "@kliko/core"
import * as Schema from "effect/Schema"

const HttpsUrl = Schema.String.check(Schema.isPattern(/^https:\/\/\S+$/, { expected: "an https URL" }))

/** A municipality with Circulus's own number for it. */
export const CirculusMunicipality = Schema.Struct({
  circulusId: Schema.Int,
  municipality: Municipality.Municipality
})
export interface CirculusMunicipality extends Schema.Schema.Type<typeof CirculusMunicipality> {}

export const Registry = Schema.Struct({
  /** The collector id: part of every cache key, so never change it. */
  id: Schema.Literal("circulus"),
  name: Schema.NonEmptyString,
  /** Where residents find the calendar themselves. */
  website: HttpsUrl,
  /** The day the served list was last proven against the live site. */
  verifiedAt: PlainDate.PlainDate,
  served: Schema.Array(CirculusMunicipality),
  excluded: Schema.Array(Municipality.Exclusion),
  /** Public pages that list Circulus's municipalities. */
  sources: Schema.NonEmptyArray(HttpsUrl)
})
export interface Registry extends Schema.Schema.Type<typeof Registry> {}

const m = (code: string, name: string) => ({ code, name })
const c = (circulusId: number, code: string, name: string) => ({ circulusId, municipality: m(code, name) })

export const VERIFIED = "2026-12-12"

export const registry: Registry = Schema.decodeSync(Registry)({
  id: "circulus",
  name: "Circulus",
  website: "https://www.circulus.nl/afvalkalender/",
  verifiedAt: VERIFIED,
  served: [
    c(2, "0200", "Apeldoorn"),
    c(3, "1876", "Bronckhorst"),
    c(4, "0213", "Brummen"),
    c(5, "0150", "Deventer"),
    c(6, "0221", "Doesburg"),
    c(11, "0226", "Duiven"),
    c(7, "0232", "Epe"),
    c(8, "0262", "Lochem"),
    c(13, "0275", "Rheden"),
    c(14, "0277", "Rozendaal"),
    c(10, "0285", "Voorst"),
    c(12, "0293", "Westervoort"),
    c(9, "0301", "Zutphen")
  ],
  excluded: [],
  sources: [
    "https://www.circulus.nl/bronckhorst/onze-diensten/beleid-organisatie/",
    "https://www.circulus.nl/afvalkalender/"
  ]
})
