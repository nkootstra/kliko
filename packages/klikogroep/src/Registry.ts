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
 *   dates the minicontainers of homes at street level; residual waste and
 *   flats go to underground containers it does not date.
 *
 * Both are listed only to say why Kliko does not answer there yet: no
 * municipality is served until its live test admits it (30 random homes, see
 * `VERIFICATION.md`), and both calendars leave real addresses out (an
 * owner's decision on `unlisted` is pending).
 *
 * The calendar route takes the house number only, and how it reads a letter
 * or addition is undocumented: a unit with a letter or addition is never
 * asked for, and never answered with its bare number's days (see
 * `findAddresses`). Kliko Groep's answer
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

/** Maassluis's rule for every minicontainer, from maassluis.nl/afval-huishoudelijk-afval (2026-12-20). */
const MAASSLUIS = "U mag de minicontainer op de avond voor de ophaaldag vanaf 20.00 uur buiten zetten. " +
  "Op de dag dat de minicontainer wordt geleegd dient u deze voor 7.00 uur 's ochtends buiten te zetten."

const credit = (municipality: string, host: string) =>
  `Calendar from the Gemeente ${municipality}'s Kliko Groep residents' portal (${host}, Kliko Container Manager by Kliko Groep), read by Kliko. ` +
  `Kliko is not affiliated with Kliko Groep or the municipality.`

const raw = [
  {
    id: "klikogroep-oude-ijsselstreek",
    name: "Gemeente Oude IJsselstreek",
    portal: { host: "https://cp-oudeijsselstreek.klikocontainermanager.com", clientId: "454" },
    website: "https://www.oude-ijsselstreek.nl/afvalportaal",
    verifiedAt: VERIFIED,
    served: [],
    excluded: [{
      municipality: m("1509", "Oude IJsselstreek"),
      reason: "The Gemeente Oude IJsselstreek's calendar in Kliko Groep's residents' portal does not know some real addresses " +
        "(11 of 90 sampled homes, checked 2026-12-20; flats have no containers of their own), and Kliko would answer them as not found. " +
        "See https://www.oude-ijsselstreek.nl/afvalportaal."
    }],
    unlisted: [],
    attribution: credit("Oude IJsselstreek", "cp-oudeijsselstreek.klikocontainermanager.com"),
    // The standard set of containers at the door, from oude-ijsselstreek.nl/huishoudelijke-afvalinzameling (2026-12-20).
    codes: {
      rest: "GREY", // "Een 140L container met grijze deksel voor het restafval."
      "gft+e": "GREEN", // "Een 240L container met groene deksel voor groente-, fruit- en tuinafval + etensresten (gft+e)."
      pbd: "PACKAGES", // "Een 240L container met oranje deksel voor plastic verpakkingen, blik en drinkpakken (pbd)."
      papier: "PAPER" // "Een 240L container met blauwe deksel voor papier en karton."
    },
    // None: the municipality's pages give no time or evening to put the containers out.
    putOut: {},
    sources: [
      "https://www.oude-ijsselstreek.nl/afvalportaal",
      "https://www.oude-ijsselstreek.nl/huishoudelijke-afvalinzameling",
      "https://cp-oudeijsselstreek.klikocontainermanager.com"
    ]
  },
  {
    id: "klikogroep-maassluis",
    name: "Gemeente Maassluis",
    portal: { host: "https://cp-maassluis.klikocontainermanager.com", clientId: "505" },
    website: "https://www.maassluis.nl/afval-app",
    verifiedAt: VERIFIED,
    served: [],
    excluded: [{
      municipality: m("0556", "Maassluis"),
      reason: "The Gemeente Maassluis's calendar in Kliko Groep's residents' portal dates the minicontainers of homes at street level only " +
        "(27 of 90 sampled homes had no day in it, checked 2026-12-20), and not residual waste, which goes to underground containers. " +
        "See https://www.maassluis.nl/afval-app."
    }],
    unlisted: [],
    attribution: credit("Maassluis", "cp-maassluis.klikocontainermanager.com"),
    // The minicontainers of homes at street level ("laagbouwwoningen"), from maassluis.nl/afval-app (2026-12-20):
    // "groente-, fruit-, tuinafval en etensresten (gft+e) plastic, metalen verpakkingen en drinkpakken (pmd) oud
    // papier en karton (opk)". Residual waste goes to underground containers, which the calendar does not date.
    codes: {
      GFT: "GREEN",
      PMD: "PACKAGES",
      OPK: "PAPER" // the minicontainer with the blue lid (maassluis.nl/afval-oud-papier-en-karton)
    },
    putOut: {
      GFT: { from: "EveningBefore", instruction: MAASSLUIS, earliest: "20:00" },
      PMD: { from: "EveningBefore", instruction: MAASSLUIS, earliest: "20:00" },
      OPK: { from: "EveningBefore", instruction: MAASSLUIS, earliest: "20:00" }
    },
    sources: [
      "https://www.maassluis.nl/afval-app",
      "https://www.maassluis.nl/afval-huishoudelijk-afval",
      "https://www.maassluis.nl/aanbiedplaatsen",
      "https://www.maassluis.nl/afval-oud-papier-en-karton",
      "https://cp-maassluis.klikocontainermanager.com"
    ]
  }
]

/** Every entry, decoded: a typo fails when the module loads. */
export const entries: Registry = Schema.decodeUnknownSync(Registry)(raw)
