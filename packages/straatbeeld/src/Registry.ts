/**
 * The municipalities Kliko answers for through Straatbeeld Online, the public
 * space and waste platform Solid Digital (`soliddigital.nl`) runs for Dutch
 * municipalities (`straatbeeld.online`).
 *
 * Straatbeeld is the software, not the collector. Each entry is one
 * municipality's deployment, with its own API host (`host`), which the SDK
 * talks to and nothing else:
 *
 * - `drimmelen`: the Gemeente Drimmelen's calendar
 *   (`drimmelen.afvalkalender.straatbeeld.online`, and the Drimmelen app).
 *   Listed only to say why Kliko does not answer there yet: Kliko is still
 *   checking its calendar. 2027 is published (seen 2026-12-24), but the
 *   admission run found a unit whose calendar differs from its house
 *   number's (see `VERIFICATION.md`).
 *
 * The only other public deployment, Geertruidenberg's, runs Straatbeeld for
 * reports about public space, not for its waste calendar (its calendar
 * endpoint answers 500); Geertruidenberg's calendar comes from Opzet.
 *
 * Straatbeeld's calendar endpoint takes only a postcode and house number and
 * names no municipality, so routing is PDOK's. Each entry has its own stream
 * table (`names`, see `schemas/PickupType.ts`) and the collector's own put-out
 * rule per stream, quoted as published (`putOut`).
 *
 * A municipality is listed under `served` only after the live test proved it
 * (see `VERIFICATION.md`). Decoded with {@link Registry} when this module
 * loads, so a typo fails at startup and in the tests, never per request.
 */
import { Municipality, PlainDate, PutOut } from "@kliko/core"
import * as Schema from "effect/Schema"
import { Rule } from "./schemas/PickupType.ts"

const HttpsUrl = Schema.String.check(Schema.isPattern(/^https:\/\/\S+$/, { expected: "an https URL" }))

/** A deployment's API host: `https://<deployment>.api.straatbeeld.online`, nothing else. */
const ApiHost = Schema.String.check(
  Schema.isPattern(/^https:\/\/[a-z][a-z0-9-]*\.api\.straatbeeld\.online$/, { expected: "a Straatbeeld API host" })
)

export const Entry = Schema.Struct({
  /** The collector id: part of every cache key, so never change it. */
  id: Schema.Literals(["drimmelen"]),
  name: Schema.NonEmptyString,
  /** The deployment's API host. Never taken from a caller or a response. */
  host: ApiHost,
  /** Where residents find the calendar themselves. */
  website: HttpsUrl,
  /** The day the served list was last proven against the live service. */
  verifiedAt: PlainDate.PlainDate,
  /** Empty for an entry that only says why a municipality is left out. */
  served: Schema.Array(Municipality.Municipality),
  excluded: Schema.Array(Municipality.Exclusion),
  /** Shown with every answer: where the calendar comes from. No licence is claimed (see the README). */
  attribution: Schema.NonEmptyString,
  /** What each of this deployment's stream names means. */
  names: Schema.Record(Schema.String, Rule),
  /** The collector's own put-out rule per stream name, where it publishes one. */
  putOut: Schema.Record(Schema.String, PutOut),
  /** Public pages for the municipality, the streams and the put-out rules. */
  sources: Schema.NonEmptyArray(HttpsUrl)
})
export interface Entry extends Schema.Schema.Type<typeof Entry> {}

export const Registry = Schema.NonEmptyArray(Entry)
export type Registry = typeof Registry.Type

const m = (code: string, name: string) => ({ code, name })

export const VERIFIED = "2026-12-14"

/** Drimmelen's put-out rule for everything collected at home, from drimmelen.nl/afval/afvalkalender (2026-12-14). */
const DRIMMELEN = "Zorg ervoor dat uw afval voor 7.00 uur aan de straat staat met de handvatten naar de straat gekeerd."

const raw = [
  {
    id: "drimmelen",
    name: "Gemeente Drimmelen",
    host: "https://drimmelen.api.straatbeeld.online",
    website: "https://drimmelen.afvalkalender.straatbeeld.online",
    verifiedAt: VERIFIED,
    served: [],
    excluded: [{
      municipality: m("1719", "Drimmelen"),
      reason: "Drimmelen's 2027 calendar is in Straatbeeld (seen 2026-12-24), and Kliko is still checking it before it answers " +
        "for Drimmelen. See https://drimmelen.afvalkalender.straatbeeld.online."
    }],
    attribution: "Calendar from Straatbeeld Online (straatbeeld.online, by Solid Digital), for the Gemeente Drimmelen, read by Kliko. " +
      "Kliko is not affiliated with Straatbeeld, Solid Digital or the municipality.",
    names: {
      rest: "GREY", // "Restafval"
      gft: "GREEN", // "GFT"
      pbd: "PACKAGES", // "Plastic afval": plastic, blik en drinkpakken (PMD on drimmelen.nl)
      papier: "PAPER" // "Papier"
    },
    putOut: {
      rest: { from: "EveningBefore", instruction: DRIMMELEN },
      gft: { from: "EveningBefore", instruction: DRIMMELEN },
      pbd: { from: "EveningBefore", instruction: DRIMMELEN },
      papier: { from: "EveningBefore", instruction: DRIMMELEN }
    },
    sources: [
      "https://drimmelen.nl/afval/afvalkalender",
      "https://drimmelen.afvalkalender.straatbeeld.online"
    ]
  }
]

/** Every entry, decoded: a typo fails when the module loads. */
export const entries: Registry = Schema.decodeUnknownSync(Registry)(raw)
