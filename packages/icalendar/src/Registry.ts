/**
 * The municipalities Kliko answers for from a calendar file (iCalendar,
 * `.ics`) the municipality itself publishes per address and year, and the
 * candidates it leaves out, each with the reason.
 *
 * One entry per municipality, declarative: where its calendar site is
 * (`source`), how its waste names map onto Kliko's types (`labels`, see
 * `schemas/PickupType.ts`), its own put-out rules per name, quoted as
 * published (`putOut`), and the credit shown with every answer. An entry
 * whose `source` is null only says why Kliko leaves the municipality out; it
 * is never asked about an address.
 *
 * `source` is a Sitebox calendar site (CARE Internet Services' CMS, which
 * Borsele runs at `afvalkalender.borsele.nl` and Goes at `afvalkalender.goes.nl`): a result page per address
 * (`pagePath`) that links one calendar file per published year (`icsPath`).
 * The page is what says the address is known and which years are
 * published; the file never does (see `operations/findAddresses.ts`). In the
 * paths, `{postcode}` is `0000ZZ`, `{house}` the number and letter (`12A`),
 * `{year}` four digits. A site that takes additions writes them as its own
 * address form sends residents: after a hyphen (`12-3`), and right after a
 * letter (`12A3`).
 *
 * A municipality is listed under `served` only after the live test proved it
 * (see `VERIFICATION.md`). Decoded with {@link Registry} when this module
 * loads, so a typo fails at startup and in the tests, never per request.
 */
import { Municipality, PlainDate, PutOut } from "@kliko/core"
import * as Schema from "effect/Schema"
import { Rule } from "./schemas/PickupType.ts"

const HttpsUrl = Schema.String.check(Schema.isPattern(/^https:\/\/\S+$/, { expected: "an https URL" }))
const HttpsOrigin = Schema.String.check(Schema.isPattern(/^https:\/\/[a-z0-9.-]+$/, { expected: "an https origin, no path" }))
const PagePath = Schema.String.check(
  Schema.isPattern(/^\/(?=.*\{postcode\})(?=.*\{house\})[A-Za-z0-9/{}._-]*$/, { expected: "a path with {postcode} and {house}" })
)
const IcsPath = Schema.String.check(
  Schema.isPattern(/^\/(?=.*\{postcode\})(?=.*\{house\})(?=.*\{year\})[A-Za-z0-9/{}._-]*\.ics$/, {
    expected: "a .ics path with {postcode}, {house} and {year}"
  })
)

/** A Sitebox calendar site: a result page per address that links a calendar file per published year. */
export const Sitebox = Schema.Struct({
  platform: Schema.Literal("Sitebox"),
  /** The only host asked. Never taken from a caller or a response. */
  host: HttpsOrigin,
  pagePath: PagePath,
  icsPath: IcsPath,
  /**
   * The redirect that alone means "this address is unknown": its `Location`, read against `host`,
   * must stay on `host`, have this pathname (`{page}`: the address's own page path) and carry
   * `param=value`. Any other redirect (maintenance, a login) is an upstream error, never "not found".
   */
  unknown: Schema.Struct({
    pathname: Schema.NonEmptyString,
    param: Schema.NonEmptyString,
    value: Schema.NonEmptyString
  }),
  /**
   * How the site takes an addition: `refused` (its form takes a number and letter only, so an
   * address with one is "not found" without asking), or `hyphenBetweenDigits` (`{house}` joins number,
   * letter and addition with a hyphen only between two digits: `12-3`, `12A3`, `12B101`, the page the
   * site's own form sends residents to; Goes also answers `12A-3` and `12-B101`, pages its form never shows).
   */
  additions: Schema.Literals(["refused", "hyphenBetweenDigits"]),
  /**
   * An event dated outside its file's year: `refused` (the whole answer is an error), or `confirmed`: listed when the
   * page says a collection of the file's year moved to that day; shown once, from its own year's file, when that
   * file, linked by the page, lists the same day and stream; left out when it is past and in the week beside the
   * file's year, since the page lists only what is still to come. Anything else is an error.
   */
  outOfYear: Schema.Literals(["refused", "confirmed"]),
  /**
   * The markup of the result page's list of a home's next collections (`class="garbage-dates-list"` at Goes).
   * An empty file for a linked year is "no kerbside pickups" only when the page has no such list, so page and
   * file agree there is nothing to collect; an empty file beside a page that lists collections is an error.
   * Null: an empty file is always an error.
   */
  datesList: Schema.NullOr(Schema.NonEmptyString),
  /**
   * A unit with both a letter and an addition whose page has no list of next collections and whose linked files
   * list no day: answered as one collection Kliko cannot date (`no_days_published`) under these words, so the
   * resident is told to check with the collector, never "no kerbside pickups". Absent: such a unit is "no kerbside
   * pickups", as any other address with an empty calendar.
   */
  noDaysPublished: Schema.optionalKey(Schema.NonEmptyString)
})
export interface Sitebox extends Schema.Schema.Type<typeof Sitebox> {}

export const Entry = Schema.Struct({
  /** The collector id: part of every cache key, so never change it. */
  id: Schema.Literals(["borsele", "goes", "edamvolendam"]),
  name: Schema.NonEmptyString,
  /** Where residents find the calendar themselves. */
  website: HttpsUrl,
  /** The day the served list was last proven against the live site. */
  verifiedAt: PlainDate.PlainDate,
  /** Empty for an entry that only says why a municipality is left out. */
  served: Schema.Array(Municipality.Municipality),
  excluded: Schema.Array(Municipality.Exclusion),
  /**
   * A served municipality whose calendar does not list every real address (Borsele, the owner's decision of
   * 18 December 2026): there a real address it does not know (the register's exact unit, placed in that
   * municipality) is `NotListed` with `reason`, never "not found". Empty elsewhere.
   */
  unlisted: Schema.Array(Municipality.Unlisted),
  /** Shown with every answer: where the calendar comes from, as the municipality's proclaimer asks. */
  attribution: Schema.NonEmptyString,
  /** Null for an entry that serves nothing. */
  source: Schema.NullOr(Sitebox),
  /** What each name (an event's `SUMMARY`, lowercase) means. */
  labels: Schema.Record(Schema.String, Rule),
  /** The municipality's own put-out rule per name (lowercase), where it publishes one. */
  putOut: Schema.Record(Schema.String, PutOut),
  /** Public pages for the municipality, the streams, the put-out rules and the terms. */
  sources: Schema.NonEmptyArray(HttpsUrl)
})
export interface Entry extends Schema.Schema.Type<typeof Entry> {}

export const Registry = Schema.NonEmptyArray(Entry)
export type Registry = typeof Registry.Type

const m = (code: string, name: string) => ({ code, name })

export const VERIFIED = "2026-12-14"

const credit = (municipality: string, host: string) =>
  `Calendar from the Gemeente ${municipality} (${host}), read by Kliko. ` +
  `Kliko is not affiliated with the Gemeente ${municipality}.`

/**
 * Borsele's put-out rule, for every container (borsele.nl/huisvuilcontainers-algemeen, 2026-12-14):
 * out on the collection day, by 07.30. It states no earliest time.
 */
const BORSELE = "Zet uw container altijd uiterlijk om 07.30 uur buiten!"
const sameDay = (instruction: string) => ({ from: "SameDay" as const, instruction })

/**
 * Goes's put-out rule, for every container (goes.nl/ophaaldagen-afval-en-ledigingen-digid, 2026-12-14):
 * the evening before from 22.00 at the earliest, out by 07.00. Its containers are grey (residual
 * waste), green (GFT) and blue (paper) (goes.nl/rolcontainers). The Christmas tree has no rule.
 */
const GOES = "U mag uw container op zijn vroegst de avond voor de dag van lediging aanbieden, vanaf 22.00 uur. " +
  "De container moet uiterlijk om 07.00 uur 's ochtends op de aanbiedplaats staan."
const goesRule = { from: "EveningBefore" as const, instruction: GOES, earliest: "22:00" }

const raw = [
  {
    id: "borsele",
    name: "Gemeente Borsele",
    website: "https://afvalkalender.borsele.nl",
    verifiedAt: VERIFIED,
    served: [m("0654", "Borsele")],
    excluded: [],
    // The owner's decision of 18 December 2026: Borsele's calendar does not know every address the national
    // register lists (1 of 157 plain addresses in the runs of 14 to 16 December, more on 18 December), and
    // takes no additions; such an address is answered as one Borsele does not list, never "not found".
    unlisted: [{
      municipality: m("0654", "Borsele"),
      listed: "addresses on Borsele's own calendar site",
      reason: "The Gemeente Borsele's waste calendar (afvalkalender.borsele.nl) does not list this address: " +
        "its address list is not the national one, and it lists no house number additions. " +
        "The calendar for the same house number without its letter or addition is another address's, and may not " +
        "be this home's. Ask the Gemeente Borsele how this address is collected.",
      note: "Borsele's calendar does not list every real address in Borsele."
    }],
    attribution: credit("Borsele", "afvalkalender.borsele.nl"),
    source: {
      platform: "Sitebox",
      host: "https://afvalkalender.borsele.nl",
      pagePath: "/afval/afvalkalender/{postcode}/{house}",
      icsPath: "/afval/afvalkalender/{year}/{postcode}-{house}.ics",
      // Observed 2026-12-14: `Location: /afval/afvalkalender/0000ZZ/1?module=GemeenteGarbage&command=Default`.
      unknown: { pathname: "{page}", param: "command", value: "Default" },
      additions: "refused",
      // The owner's condition: every event's year equals the year asked for.
      outOfYear: "refused",
      datesList: null
    },
    labels: {
      // The result page: "Groene Container", "GFT-afval".
      "groene container": "GREEN",
      // The result page: "Grijze container", "Restafval".
      "grijze container": "GREY",
      // The result page: "Papierinzameling" (a grey container with a blue lid, or a blue one).
      "papierinzameling": "PAPER"
    },
    putOut: {
      "groene container": sameDay(BORSELE),
      "grijze container": sameDay(BORSELE),
      "papierinzameling": sameDay(BORSELE)
    },
    sources: [
      "https://afvalkalender.borsele.nl",
      "https://www.borsele.nl/huisvuilcontainers-algemeen",
      "https://www.borsele.nl/cookies-en-proclaimer"
    ]
  },
  {
    id: "goes",
    name: "Gemeente Goes",
    website: "https://afvalkalender.goes.nl",
    verifiedAt: VERIFIED,
    served: [m("0664", "Goes")],
    excluded: [],
    unlisted: [],
    attribution: credit("Goes", "afvalkalender.goes.nl"),
    source: {
      platform: "Sitebox",
      host: "https://afvalkalender.goes.nl",
      pagePath: "/{postcode}-{house}.html",
      icsPath: "/{year}/{postcode}-{house}.ics",
      // Observed 2026-12-14: `Location: /?errorGarbageAddress=true`.
      unknown: { pathname: "/", param: "errorGarbageAddress", value: "true" },
      // Observed 2026-12-19: Goes's own form sends every unit with a letter and an addition to `12A3`
      // (10 of 10 resolved units), and a unit with an addition only to `12-3`.
      additions: "hyphenBetweenDigits",
      // The owner's decision (15 December 2026): about 1 in 30 homes' files repeat a day of the next year. Observed
      // 2026-12-23: about 1 in 8 homes' 2027 files hold 30 December 2026, the day 1 January's collection moved to.
      outOfYear: "confirmed",
      // Observed 2026-12-15: 4 of 4 random homes with empty files had a page without this list; 23 of 23 with days had it.
      datesList: 'class="garbage-dates-list"',
      // The owner's decision of 20 December 2026: every unit with a letter and an addition Goes knows had an empty
      // calendar on both spellings (9 of 9 found among 30 random ones; 21 not found), so Kliko cannot tell "nothing
      // collected at the door" from "not published for this unit". Such a unit is "check with your collector".
      noDaysPublished: "Afvalkalender Goes (afvalkalender.goes.nl): geen ophaaldagen voor dit adres"
    },
    labels: {
      // The result page: "Groene container", "GFT-afval".
      "groene container": "GREEN",
      // The result page: "Grijze container", "Restafval".
      "grijze container": "GREY",
      // The result page: "Papierinzameling" (the blue container, goes.nl/rolcontainers).
      "papierinzameling": "PAPER",
      // The result page, on a GFT day: "U kunt op deze dag ook uw kerstboom aanbieden."
      "kerstboom": "TREE"
    },
    putOut: {
      "groene container": goesRule,
      "grijze container": goesRule,
      "papierinzameling": goesRule
    },
    sources: [
      "https://afvalkalender.goes.nl",
      "https://www.goes.nl/ophaaldagen-afval-en-ledigingen-digid",
      "https://www.goes.nl/rolcontainers",
      "https://www.goes.nl/cookies-en-proclaimer"
    ]
  },
  {
    id: "edamvolendam",
    name: "Gemeente Edam-Volendam",
    website: "https://www.edam-volendam.nl/afvalkalender",
    verifiedAt: VERIFIED,
    served: [],
    excluded: [{
      municipality: m("0385", "Edam-Volendam"),
      reason: "Edam-Volendam's calendar file shows the current year whatever year is asked for, and its 2027 calendar " +
        "appears online only on 1 January (checked 2026-12-14). See https://www.edam-volendam.nl/afvalkalender."
    }],
    unlisted: [],
    attribution: credit("Edam-Volendam", "www.edam-volendam.nl"),
    source: null,
    labels: {},
    putOut: {},
    sources: ["https://www.edam-volendam.nl/afvalkalender", "https://www.edam-volendam.nl/afvalkalender-0"]
  }
]

/** Every entry, decoded: a typo fails when the module loads. */
export const entries: Registry = Schema.decodeUnknownSync(Registry)(raw)
