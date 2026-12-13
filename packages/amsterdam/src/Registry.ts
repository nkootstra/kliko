/**
 * The municipality Kliko answers for through Gemeente Amsterdam's open data.
 *
 * Amsterdam collects household waste itself (Afval en Grondstoffen) and
 * publishes how, per address, as open data: the Afvalwijzer table on
 * api.data.amsterdam.nl (CC BY 4.0). One municipality, one collector. Weesp,
 * Driemond and the other villages are part of the municipality and in the
 * same table.
 *
 * `parity` records which even/odd week reading holds after a 53-week ISO
 * year (see `schemas/Rule.ts`). Add a turn only after checking Amsterdam's
 * own Afvalwijzer for an address with an even/odd schedule across the turn;
 * until then no even/odd dates are given past the 53-week year, and the
 * nightly live check fails with "due" from the day after week 53 starts.
 *
 * Decoded with {@link Registry} when this module loads, so a typo fails at
 * startup and in the tests, never per request.
 */
import { Municipality, PlainDate } from "@kliko/core"
import * as Schema from "effect/Schema"

const HttpsUrl = Schema.String.check(Schema.isPattern(/^https:\/\/\S+$/, { expected: "an https URL" }))

export const ParityTurn = Schema.Struct({
  isoYear: Schema.Int,
  parity: Schema.Literals(["iso", "alternating"]),
  /** How it was checked (where, and when). */
  source: Schema.NonEmptyString
})

export const Registry = Schema.Struct({
  /** The collector id: part of every cache key, so never change it. */
  id: Schema.Literal("amsterdam"),
  name: Schema.NonEmptyString,
  /** Where residents find their collection days themselves. */
  website: HttpsUrl,
  /** The day the served list was last proven against the live data. */
  verifiedAt: PlainDate.PlainDate,
  served: Schema.NonEmptyArray(Municipality.Municipality),
  excluded: Schema.Array(Municipality.Exclusion),
  parity: Schema.Struct({
    /** The first ISO week-year whose even/odd weeks are the week number's parity. */
    from: Schema.Int,
    turns: Schema.Array(ParityTurn)
  }),
  /** The data's licence and the attribution it asks for. */
  attribution: Schema.Struct({ text: Schema.NonEmptyString, licence: HttpsUrl, source: HttpsUrl }),
  sources: Schema.NonEmptyArray(HttpsUrl)
})
export interface Registry extends Schema.Schema.Type<typeof Registry> {}

export const VERIFIED = "2026-12-13"

export const registry: Registry = Schema.decodeSync(Registry)({
  id: "amsterdam",
  name: "Gemeente Amsterdam",
  website: "https://www.amsterdam.nl/afval/afvalwijzer/",
  verifiedAt: VERIFIED,
  served: [{ code: "0363", name: "Amsterdam" }],
  excluded: [],
  parity: {
    from: 2026,
    turns: [{
      isoYear: 2027,
      parity: "iso",
      source:
        "Owner's decision (December 2026): follow Amsterdam's own app, which reads even/odd as the ISO week " +
        "number's parity with no exception for week 53 (github.com/Amsterdam/aapp_api_services, waste/interpret_frequencies.py)"
    }]
  },
  attribution: {
    text: "Source: Gemeente Amsterdam, Afval en Grondstoffen (Afvalwijzer, open data, CC BY 4.0). Collection days worked out by Kliko from the published rules.",
    licence: "https://creativecommons.org/licenses/by/4.0/",
    source: "https://api.data.amsterdam.nl/v1/docs/datasets/afvalwijzer.html"
  },
  sources: [
    "https://api.data.amsterdam.nl/v1/docs/datasets/afvalwijzer.html",
    "https://apis.developer.overheid.nl/apis/D6XLfX6Ng"
  ]
})
