/**
 * The municipalities Kliko answers for through Kliko Groep's Container
 * Manager (`klikocontainermanager.com`), the waste-container platform whose
 * residents' portal ("Bewonersportaal") some municipalities run their waste
 * calendar on.
 *
 * Kliko Groep makes the software, not the collection. Each entry is one
 * municipality's portal, with its own host and Kliko Groep's own client id for
 * it, pinned together (`portal`): the SDK talks to that host with that id and
 * nothing else, and a host from one portal with another's id fails when this
 * module loads.
 *
 * - `klikogroep-oude-ijsselstreek`: the Gemeente Oude IJsselstreek's portal.
 * - `klikogroep-maassluis`: the Gemeente Maassluis's portal. Its calendar
 *   lists some homes only (3 of 7 sampled in December 2026).
 *
 * Both are listed only to say why Kliko does not answer there yet: no
 * municipality is served until its live test admits it (30 random homes, see
 * `VERIFICATION.md`).
 *
 * The calendar takes the house number only: Kliko Groep keys its calendar per
 * postcode and number, and a unit with a letter or addition is never answered
 * with its bare number's days (see `findAddresses`). Kliko Groep's answer
 * names no municipality, so routing is PDOK's. Each entry has its own stream
 * table (`codes`, see `schemas/PickupType.ts`) and the municipality's own
 * put-out rule per stream, quoted as published (`putOut`). `unlisted` names a
 * served municipality whose calendar lists some addresses only (the owner's
 * decision, none yet): a real address the portal does not know is `NotListed`
 * there.
 *
 * Decoded with {@link Registry} when this module loads, so a typo fails at
 * startup and in the tests, never per request.
 */
import { Municipality, PlainDate, PutOut } from "@kliko/core"
import * as Schema from "effect/Schema"
import { Rule } from "./schemas/PickupType.ts"

const HttpsUrl = Schema.String.check(Schema.isPattern(/^https:\/\/\S+$/, { expected: "an https URL" }))

/** A portal's host and Kliko Groep's client id for it, only as a pair seen live (December 2026). */
export const Portal = Schema.Union([
  Schema.Struct({ host: Schema.Literal("https://cp-maassluis.klikocontainermanager.com"), clientId: Schema.Literal("505") }),
  Schema.Struct({ host: Schema.Literal("https://cp-oudeijsselstreek.klikocontainermanager.com"), clientId: Schema.Literal("454") })
])
export type Portal = typeof Portal.Type

/** Every portal by client id: the SDK builds one requester for each. */
export const PORTALS: { readonly [Id in Portal["clientId"]]: Extract<Portal, { readonly clientId: Id }> } = {
  "505": { host: "https://cp-maassluis.klikocontainermanager.com", clientId: "505" },
  "454": { host: "https://cp-oudeijsselstreek.klikocontainermanager.com", clientId: "454" }
}

export const Entry = Schema.Struct({
  /** The collector id: part of every cache key, so never change it. */
  id: Schema.Literals(["klikogroep-maassluis", "klikogroep-oude-ijsselstreek"]),
  name: Schema.NonEmptyString,
  /** The portal's host and client id. Never taken from a caller or a response. */
  portal: Portal,
  /** Where residents find the calendar themselves. */
  website: HttpsUrl,
  /** The day the served list was last proven against the live service. */
  verifiedAt: PlainDate.PlainDate,
  /** Empty for an entry that only says why a municipality is left out. */
  served: Schema.Array(Municipality.Municipality),
  excluded: Schema.Array(Municipality.Exclusion),
  /** Served municipalities whose calendar lists some addresses only (the owner's decision). */
  unlisted: Schema.Array(Municipality.Unlisted),
  /** Shown with every answer: where the calendar comes from. No licence is claimed (see the README). */
  attribution: Schema.NonEmptyString,
  /** What each of this portal's stream codes means, matched exactly. */
  codes: Schema.Record(Schema.String, Rule),
  /** The municipality's own put-out rule per stream code, where it publishes one. */
  putOut: Schema.Record(Schema.String, PutOut),
  /** Public pages for the municipality, the streams and the put-out rules. */
  sources: Schema.NonEmptyArray(HttpsUrl)
})
export interface Entry extends Schema.Schema.Type<typeof Entry> {}

export const Registry = Schema.NonEmptyArray(Entry)
export type Registry = typeof Registry.Type

const m = (code: string, name: string) => ({ code, name })

export const VERIFIED = "2026-12-20"

const credit = (municipality: string, host: string) =>
  `Calendar from the Gemeente ${municipality}'s Kliko Groep residents' portal (${host}, Kliko Container Manager by Kliko Groep), read by Kliko. ` +
  `Kliko is not affiliated with Kliko Groep or the municipality.`

const raw = [
  {
    id: "klikogroep-oude-ijsselstreek",
    name: "Gemeente Oude IJsselstreek",
    portal: { host: "https://cp-oudeijsselstreek.klikocontainermanager.com", clientId: "454" },
    website: "https://cp-oudeijsselstreek.klikocontainermanager.com",
    verifiedAt: VERIFIED,
    served: [],
    excluded: [{
      municipality: m("1509", "Oude IJsselstreek"),
      reason: "Kliko has not yet checked the Gemeente Oude IJsselstreek's calendar in Kliko Groep's residents' portal against 30 random homes. " +
        "See https://cp-oudeijsselstreek.klikocontainermanager.com."
    }],
    unlisted: [],
    attribution: credit("Oude IJsselstreek", "cp-oudeijsselstreek.klikocontainermanager.com"),
    codes: {
      rest: "GREY",
      "gft+e": "GREEN",
      pbd: "PACKAGES", // plastic, blik en drinkpakken
      papier: "PAPER"
    },
    putOut: {},
    sources: [
      "https://cp-oudeijsselstreek.klikocontainermanager.com"
    ]
  },
  {
    id: "klikogroep-maassluis",
    name: "Gemeente Maassluis",
    portal: { host: "https://cp-maassluis.klikocontainermanager.com", clientId: "505" },
    website: "https://cp-maassluis.klikocontainermanager.com",
    verifiedAt: VERIFIED,
    served: [],
    excluded: [{
      municipality: m("0556", "Maassluis"),
      reason: "The Gemeente Maassluis's calendar in Kliko Groep's residents' portal lists some homes only (3 of 7 sampled, checked 2026-12-20), " +
        "so Kliko cannot tell a home it leaves out from an address that does not exist. See https://cp-maassluis.klikocontainermanager.com."
    }],
    unlisted: [],
    attribution: credit("Maassluis", "cp-maassluis.klikocontainermanager.com"),
    codes: {
      GFT: "GREEN",
      PMD: "PACKAGES"
    },
    putOut: {},
    sources: [
      "https://cp-maassluis.klikocontainermanager.com"
    ]
  }
]

/** Every entry, decoded: a typo fails when the module loads. */
export const entries: Registry = Schema.decodeUnknownSync(Registry)(raw)
