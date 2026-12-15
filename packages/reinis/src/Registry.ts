/**
 * The municipalities Kliko answers for through Reinis's calendar.
 *
 * Reinis is one company with one calendar site, so it is one collector. Its
 * site's own configuration names the municipalities it works for (Nissewaard
 * and Voorne aan Zee), and both municipalities' own websites send residents
 * to Reinis for the calendar (see `sources`). Nissewaard is left out until
 * Reinis has published next year for every address there. Reinis's answer names the
 * municipality of every address it finds (`gemeente`, as Reinis writes it):
 * an address is accepted only if that name is one listed under `served`.
 *
 * A municipality is listed under `served` only after the live test proved it
 * (see `VERIFICATION.md`). Decoded with {@link Registry} when this module
 * loads, so a typo fails at startup and in the tests, never per request.
 */
import { Municipality, PlainDate } from "@kliko/core"
import * as Schema from "effect/Schema"

const HttpsUrl = Schema.String.check(Schema.isPattern(/^https:\/\/\S+$/, { expected: "an https URL" }))

/** A municipality, with the name Reinis's answer gives it. */
export const ReinisMunicipality = Schema.Struct({
  /** `gemeente` in Reinis's answer for an address there, exactly. */
  reinisName: Schema.NonEmptyString,
  municipality: Municipality.Municipality
})
export interface ReinisMunicipality extends Schema.Schema.Type<typeof ReinisMunicipality> {}

export const Registry = Schema.Struct({
  /** The collector id: part of every cache key, so never change it. */
  id: Schema.Literal("reinis"),
  name: Schema.NonEmptyString,
  /** Where residents find the calendar themselves. */
  website: HttpsUrl,
  /** The day the served list was last proven against the live site. */
  verifiedAt: PlainDate.PlainDate,
  served: Schema.NonEmptyArray(ReinisMunicipality),
  excluded: Schema.Array(Municipality.Exclusion),
  /** Shown with every answer: where the calendar comes from. No licence is claimed (see the README). */
  attribution: Schema.NonEmptyString,
  /** Public pages that send residents of each municipality to Reinis's calendar. */
  sources: Schema.NonEmptyArray(HttpsUrl)
})
export interface Registry extends Schema.Schema.Type<typeof Registry> {}

const r = (reinisName: string, code: string, name: string) => ({ reinisName, municipality: { code, name } })

export const VERIFIED = "2026-12-15"

/** Why Nissewaard is left out: Reinis's own calendar, read for random homes there (see `VERIFICATION.md`). */
export const NISSEWAARD = "Reinis has not published 2027 for every Nissewaard address: 7 of 36 sampled homes had only the " +
  "Christmas-tree round, published through January 2027 (checked 15 Dec 2026), so Kliko cannot answer for all of them. " +
  "See https://reinis.nl/kalender."

export const registry: Registry = Schema.decodeSync(Registry)({
  id: "reinis",
  name: "Reinis",
  website: "https://reinis.nl/kalender",
  verifiedAt: VERIFIED,
  served: [r("Voorne aan Zee", "1992", "Voorne aan Zee")],
  excluded: [{
    municipality: { code: "1930", name: "Nissewaard" },
    reason: NISSEWAARD
  }],
  attribution: "Calendar from Reinis (reinis.nl), read by Kliko. Kliko is not affiliated with Reinis.",
  sources: [
    "https://www.nissewaard.nl/wonen-en-leefomgeving/beheer-van-de-leefomgeving/afval",
    "https://www.voorneaanzee.nl/afvalkalender",
    "https://reinis.nl/kalender"
  ]
})
