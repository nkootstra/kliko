/**
 * The municipalities Kliko answers for through Afvalhulp (`mijn.afvalhulp.nl`),
 * the waste app and site built by Fruitcake B.V. for OMS and SSI Schäfer
 * Plastics Benelux B.V. Its calendar is "ingevoerd door uw gemeente via ons
 * afvalbeheersysteem" (its privacy policy): the municipality's own data.
 *
 * Afvalhulp is the software, not the collector. Each entry is a collector as
 * residents know it, and names the municipality as Afvalhulp writes it in its
 * page titles (`tenant`, "Gemeente Terneuzen"): an address is accepted only
 * when Afvalhulp puts it there.
 *
 * - `terneuzen`: the Gemeente Terneuzen, which "gebruikt enkel de app
 *   Afvalhulp" (www.terneuzen.nl/direct-regelen/de-afvalapp-afvalhulp/).
 *
 * Each entry has its own product table (`products`) and the collector's own
 * put-out rule per product, quoted as published, where it publishes one
 * (`putOut`; Terneuzen publishes none: its app only notifies residents at
 * 20.00 the evening before, which is not a rule).
 *
 * A municipality is listed under `served` only after the live test proved it
 * (see `VERIFICATION.md`). Decoded with {@link Registry} when this module
 * loads, so a typo fails at startup and in the tests, never per request.
 */
import { Municipality, PickupType, PlainDate, PutOut } from "@kliko/core"
import * as Schema from "effect/Schema"

const HttpsUrl = Schema.String.check(Schema.isPattern(/^https:\/\/\S+$/, { expected: "an https URL" }))

export const Entry = Schema.Struct({
  /** The collector id: part of every cache key, so never change it. */
  id: Schema.Literals(["terneuzen"]),
  name: Schema.NonEmptyString,
  /** Where residents find the calendar themselves. */
  website: HttpsUrl,
  /** The municipality as Afvalhulp's page titles name it (`Ledigingsschema – Gemeente Terneuzen – Afvalhulp`). */
  tenant: Schema.NonEmptyString,
  /** The day the served list was last proven against the live site. */
  verifiedAt: PlainDate.PlainDate,
  served: Schema.Array(Municipality.Municipality),
  excluded: Schema.Array(Municipality.Exclusion),
  /**
   * Served municipalities whose Afvalhulp list lacks some real addresses (the
   * owner's decision): such an address is `NotListed` with these texts, never
   * "not found". Afvalhulp's address list is not the national register.
   */
  unlisted: Schema.Array(Municipality.Unlisted),
  /** Shown with every answer: where the calendar comes from. No licence is claimed (see the README). */
  attribution: Schema.NonEmptyString,
  /** What each of this municipality's products means. */
  products: Schema.Record(Schema.String, PickupType.KnownPickupTypeKey),
  /** The collector's own put-out rule per product, where it publishes one. */
  putOut: Schema.Record(Schema.String, PutOut),
  /** Public pages for the municipality, the streams and the put-out rules. */
  sources: Schema.NonEmptyArray(HttpsUrl)
})
export interface Entry extends Schema.Schema.Type<typeof Entry> {}

export const Registry = Schema.NonEmptyArray(Entry)
export type Registry = typeof Registry.Type

const m = (code: string, name: string) => ({ code, name })

export const VERIFIED = "2026-12-14"

const credit = (municipality: string) =>
  `Calendar from Afvalhulp (mijn.afvalhulp.nl, managed by OMS for SSI Schäfer), entered by the ${municipality}, read by Kliko. ` +
  "Kliko is not affiliated with Afvalhulp, OMS, SSI Schäfer or the municipality."

const raw = [
  {
    id: "terneuzen",
    name: "Gemeente Terneuzen",
    website: "https://www.terneuzen.nl/direct-regelen/de-afvalapp-afvalhulp/",
    tenant: "Gemeente Terneuzen",
    verifiedAt: VERIFIED,
    served: [m("0715", "Terneuzen")],
    excluded: [],
    unlisted: [{
      municipality: m("0715", "Terneuzen"),
      listed: "addresses in Afvalhulp's own address list",
      reason: "Afvalhulp, the Gemeente Terneuzen's waste calendar, does not list this address. " +
        "Its address list is not the national one, and it can also be briefly unavailable. " +
        "Look the address up at mijn.afvalhulp.nl or in the Afvalhulp app, or ask the Gemeente Terneuzen.",
      note: "Afvalhulp's address list is not the national one: some real addresses in Terneuzen are not on it."
    }],
    attribution: credit("Gemeente Terneuzen"),
    products: {
      GFT: "GREEN", // the green container ("Meer in de groene bak", Afvalhulp news, 13 May 2026)
      Papier: "PAPER",
      // The grey container: residual waste with PMD in it. "In uw grijze bak hoort PMD+. […] De + staat
      // voor restafval." (Afvalhulp's Scheidingsinformatie for Terneuzen, mijn.afvalhulp.nl/waste-flows);
      // "Nu worden PMD en restafval na inzameling
      // nog van elkaar gescheiden" (www.terneuzen.nl, "Minder restafval, meer hergebruik", 3 December 2026).
      "PMD+": "GREY_PACKAGES"
    },
    putOut: {},
    sources: [
      "https://mijn.afvalhulp.nl/gemeenten",
      "https://www.terneuzen.nl/direct-regelen/de-afvalapp-afvalhulp/",
      "https://mijn.afvalhulp.nl/waste-flows",
      "https://www.terneuzen.nl/nieuws/minder-restafval-meer-hergebruik-van-waardevolle-grondstoffen/"
    ]
  }
]

/** Every entry, decoded: a typo fails when the module loads. */
export const entries: Registry = Schema.decodeUnknownSync(Registry)(raw)
