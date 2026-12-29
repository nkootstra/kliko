/**
 * The municipalities Kliko answers for through MijnAfvalwijzer, grouped by
 * who publishes their calendar there.
 *
 * MijnAfvalwijzer (AfvalWijzer, by MV Infoprojects B.V.) is one website for
 * many municipalities: the address alone selects the calendar, with no
 * per-municipality key or host. So an entry is not a configuration of the
 * platform but the record of a proven municipality: who residents know as
 * their collector, where to check, and the waste-type rules only that
 * municipality needs. A municipality is listed under `served` only after the
 * live test proved it (see `VERIFICATION.md`); municipalities on the
 * platform that failed it are under `excluded`, with the reason shown to
 * people.
 *
 * Where the company that drives the trucks could not be verified, the entry
 * is the municipality itself ("Gemeente X"): it is responsible for household
 * collection and publishes the calendar.
 *
 * Every entry is decoded with {@link Entry} when this module loads, so a typo
 * fails at startup and in the tests, never per request.
 */
import { Municipality, PlainDate } from "@kliko/core"
import type * as Arr from "effect/Array"
import * as Schema from "effect/Schema"
import { HOST } from "./Config.ts"
import { Rules } from "./schemas/PickupType.ts"

/** The collector id: part of every cache key, so never change one. */
export const EntryId = Schema.String.check(Schema.isPattern(/^[a-z]+$/, { expected: "lower-case letters" }))

const HttpsUrl = Schema.String.check(Schema.isPattern(/^https:\/\/\S+$/, { expected: "an https URL" }))

export const Entry = Schema.Struct({
  id: EntryId,
  /** The collector, or the municipality where the collector is not verified. */
  name: Schema.NonEmptyString,
  /** Where residents find the calendar themselves. */
  website: HttpsUrl,
  /** The day the served list was last proven against the live site. */
  verifiedAt: PlainDate.PlainDate,
  /** May be empty: an entry whose every municipality is excluded still explains why. */
  served: Schema.Array(Municipality.Municipality),
  excluded: Schema.Array(Municipality.Exclusion),
  /**
   * Served municipalities whose calendar lists some addresses only, the
   * owner's decision (Rotterdam: homes with their own bins). A real address
   * the site does not know is `NotListed` there, checked against the national
   * address register, never "not found" or "no pickups".
   */
  unlisted: Schema.optionalKey(Schema.Array(Municipality.Unlisted)),
  /**
   * Served municipalities whose calendar does not carry some collections at all (paper collected by local clubs,
   * say), the owner's decision: the note goes with every answer for a home there without a day of those types.
   * The live test fails when a sampled home has such a day: the declaration is then out of date.
   */
  uncarried: Schema.optionalKey(Schema.Array(Municipality.Uncarried)),
  /** This entry's own waste-type rules, over the shared ones in `schemas/PickupType.ts`. */
  types: Rules,
  /** Public pages that show this municipality uses MijnAfvalwijzer. */
  sources: Schema.NonEmptyArray(HttpsUrl)
})
export interface Entry extends Schema.Schema.Type<typeof Entry> {}

const entry = Schema.decodeSync(Entry)

const VERIFIED = "2026-12-12"
/** The last publication survey of the municipalities left out until every address has next year's calendar (VERIFICATION.md). */
const SURVEYED = "2026-12-21"

/** The App Store listing of the AfvalWijzer app, which names the municipalities that use it. */
const APP_LISTING = "https://apps.apple.com/nl/app/id479597294"

const m = (code: string, name: string) => ({ code, name })

/** Rotterdam's own page on collection days, which says which homes the app covers and why an address is missing. */
const ROTTERDAM_PAGE = "https://www.rotterdam.nl/ophaaldagen-afval"
/** Rotterdam's map of neighbourhood containers, and how they are emptied (by sensor, on no fixed days). */
const ROTTERDAM_CONTAINERS = "https://www.rotterdam.nl/plattegrond-wijkcontainers"
const ROTTERDAM_VERIFIED = "2026-12-15"

/** A municipality that publishes its own calendar on MijnAfvalwijzer. */
const municipality = (fields: {
  readonly id: string
  readonly code: string
  readonly name: string
  readonly website?: string
  readonly types?: Rules
  /** When this municipality was proven later than the rest. */
  readonly verifiedAt?: string
  /** Collections its calendar does not carry at all, the owner's decision (`Entry.uncarried`). */
  readonly uncarried?: Omit<Municipality.Uncarried, "municipality">
}) =>
  entry({
    id: fields.id,
    name: `Gemeente ${fields.name}`,
    website: fields.website ?? HOST,
    verifiedAt: fields.verifiedAt ?? VERIFIED,
    served: [m(fields.code, fields.name)],
    excluded: [],
    ...(fields.uncarried === undefined ? {} : { uncarried: [{ municipality: m(fields.code, fields.name), ...fields.uncarried }] }),
    types: fields.types ?? {},
    sources: [APP_LISTING, ...(fields.website === undefined ? [] : [fields.website])]
  })

/**
 * A municipality on the site that failed the proof: more than about 1 in 30
 * sampled homes have pickups this year but none next year (counts in
 * `VERIFICATION.md`).
 */
const notYetPublished = (fields: { readonly id: string; readonly code: string; readonly name: string }) =>
  entry({
    id: fields.id,
    name: `Gemeente ${fields.name}`,
    website: HOST,
    verifiedAt: SURVEYED,
    served: [],
    excluded: [{
      municipality: m(fields.code, fields.name),
      reason:
        `${fields.name} has not published next year's calendar on MijnAfvalwijzer for every address yet (checked ${SURVEYED}). See ${HOST}.`
    }],
    types: {},
    sources: [APP_LISTING]
  })

export const entries: Arr.NonEmptyReadonlyArray<Entry> = [
  entry({
    id: "cure",
    name: "Cure",
    website: "https://www.cure-afvalbeheer.nl",
    verifiedAt: VERIFIED,
    served: [m("0772", "Eindhoven"), m("1771", "Geldrop-Mierlo"), m("0858", "Valkenswaard")],
    excluded: [],
    types: {},
    sources: ["https://www.cure-afvalbeheer.nl", HOST]
  }),
  municipality({ id: "aaenhunze", code: "1680", name: "Aa en Hunze", verifiedAt: "2026-12-17" }),
  // https://www.alphen-chaam.nl/ophaaldagenafval links MijnAfvalwijzer as the municipality's calendar (read 2026-12-20).
  entry({
    id: "alphenchaam",
    name: "Gemeente Alphen-Chaam",
    website: "https://www.alphen-chaam.nl/ophaaldagenafval",
    verifiedAt: "2026-12-20",
    served: [m("1723", "Alphen-Chaam")],
    excluded: [],
    types: {},
    sources: ["https://www.alphen-chaam.nl/ophaaldagenafval"]
  }),
  municipality({ id: "amstelveen", code: "0362", name: "Amstelveen" }),
  // https://www.baarle-nassau.nl/ophaaldagenafval links MijnAfvalwijzer as the municipality's calendar (read 2026-12-20).
  entry({
    id: "baarlenassau",
    name: "Gemeente Baarle-Nassau",
    website: "https://www.baarle-nassau.nl/ophaaldagenafval",
    verifiedAt: "2026-12-20",
    served: [m("0744", "Baarle-Nassau")],
    excluded: [],
    types: {},
    sources: ["https://www.baarle-nassau.nl/ophaaldagenafval"]
  }),
  notYetPublished({ id: "barneveld", code: "0203", name: "Barneveld" }),
  // https://www.beesel.nl/inwoners/afval-en-milieu/afvalkalender links MijnAfvalwijzer as the municipality's calendar,
  // "de Afvalwijzer van RD Maasland" (read 2026-12-20). The page's own waste guide (checked 2026-12-20): chemical
  // waste is brought on set days, 15.30 to 18.30, to the Markt in Beesel ("KCA Beesel") or the Kerkplein in Offenbeek
  // ("KCA Offenbeek"), as in Horst aan de Maas and Zoeterwoude. "Oud ijzer" stays "check with your collector": clubs
  // collect it at the door once a year in some villages, homes outside them only after registering, and in October it
  // is brought somewhere instead (VERIFICATION.md).
  entry({
    id: "beesel",
    name: "Gemeente Beesel",
    website: "https://www.beesel.nl/inwoners/afval-en-milieu/afvalkalender",
    verifiedAt: "2026-12-20",
    served: [m("0889", "Beesel")],
    excluded: [],
    types: { "kga|kca beesel": "MOBILE_DROP_OFF", "kca|kca offenbeek": "MOBILE_DROP_OFF" },
    sources: ["https://www.beesel.nl/inwoners/afval-en-milieu/afvalkalender"]
  }),
  municipality({ id: "bergeijk", code: "1724", name: "Bergeijk" }),
  // https://www.bladel.nl/afvalwijzer links MijnAfvalwijzer as the municipality's calendar (read 2026-12-20).
  entry({
    id: "bladel",
    name: "Gemeente Bladel",
    website: "https://www.bladel.nl/afvalwijzer",
    verifiedAt: "2026-12-20",
    served: [m("1728", "Bladel")],
    excluded: [],
    types: {},
    sources: ["https://www.bladel.nl/afvalwijzer"]
  }),
  municipality({ id: "dijkenwaard", code: "1980", name: "Dijk en Waard", website: "https://www.dijkenwaard.nl/afval/afvalwijzer" }),
  municipality({ id: "dongen", code: "0766", name: "Dongen" }),
  municipality({ id: "dronten", code: "0303", name: "Dronten" }),
  municipality({ id: "eersel", code: "0770", name: "Eersel" }),
  municipality({
    id: "gilzeenrijen",
    code: "0784",
    name: "Gilze en Rijen",
    // The municipality collects itself: "U krijgt dan een bericht, voordat wij uw afval ophalen" (its page).
    website: "https://www.gilzerijen.nl/ophaaldagenafval",
    verifiedAt: "2026-12-14"
  }),
  municipality({ id: "hilvarenbeek", code: "0798", name: "Hilvarenbeek" }),
  // Left out on 27 December 2026, the owner's decision of 19 December: MijnAfvalwijzer still shows homes in Horst aan de
  // Maas a 2026 calendar with no 2027 day (VERIFICATION.md, "Horst aan de Maas"). Its own rules stay for its return:
  // the page's own waste guide (checked 2026-12-12) says kitchen waste is collected at home weekly in its own
  // container, and chemical waste is handed in at the village in May and November.
  entry({
    id: "horstaandemaas",
    name: "Gemeente Horst aan de Maas",
    website: HOST,
    verifiedAt: "2026-12-27",
    served: [],
    excluded: [{
      municipality: m("1507", "Horst aan de Maas"),
      reason:
        `Horst aan de Maas has not published next year's calendar on MijnAfvalwijzer for every address yet (checked 2026-12-27). See ${HOST}.`
    }],
    types: { "keukenafval|keukenafval": "KERBSIDE", "kca|kca / dorp": "MOBILE_DROP_OFF" },
    sources: [APP_LISTING]
  }),
  municipality({ id: "kampen", code: "0166", name: "Kampen" }),
  municipality({ id: "katwijk", code: "0537", name: "Katwijk" }),
  entry({
    id: "lansingerland",
    name: "REMONDIS",
    website: HOST,
    verifiedAt: "2026-12-21",
    served: [m("1621", "Lansingerland")],
    excluded: [],
    types: {},
    sources: ["https://persberichten.lansingerland.nl/persberichten/wijziging-routes-afvalinzameling/"]
  }),
  notYetPublished({ id: "leiderdorp", code: "0547", name: "Leiderdorp" }),
  municipality({ id: "leudal", code: "1640", name: "Leudal" }),
  municipality({ id: "loonopzand", code: "0809", name: "Loon op Zand", website: "https://www.loonopzand.nl/afval/afvalwijzer" }),
  municipality({ id: "maasgouw", code: "1641", name: "Maasgouw" }),
  municipality({ id: "meierijstad", code: "1948", name: "Meierijstad" }),
  municipality({ id: "meppel", code: "0119", name: "Meppel" }),
  municipality({
    id: "middengroningen",
    code: "1952",
    name: "Midden-Groningen",
    verifiedAt: "2026-12-17",
    // The municipality's Uitvoeringsbesluit Afvalstoffenverordening 2020 (CVDR733436, in force from 2025),
    // article 6: PMD in the municipality's PMD bags at every home at least every two weeks, and old paper in a
    // minicontainer at every home at least every six weeks. "Takkenroute" (article 13) and "Grofvuil" are
    // collected only on request, for a fee, and stay "check with your collector".
    types: { "plastic|plastic": "PACKAGES", "papier|oud papier": "PAPER" }
  }),
  municipality({ id: "middendrenthe", code: "1731", name: "Midden-Drenthe", website: "https://www.middendrenthe.nl/afval/ophaaldagen-afval" }),
  municipality({ id: "nederweert", code: "0946", name: "Nederweert" }),
  municipality({ id: "noordenveld", code: "1699", name: "Noordenveld", website: "https://www.noordenveld.nl/ophaaldagen-afval" }),
  municipality({ id: "oirschot", code: "0823", name: "Oirschot" }),
  municipality({
    id: "oldambt",
    code: "1895",
    name: "Oldambt",
    // The page's own waste guide (checked 2026-12-12): "Retourstoffen" are put out at home on the day.
    types: { "dhm|retourstoffen": "KERBSIDE" }
  }),
  municipality({
    id: "oss",
    code: "0828",
    name: "Oss",
    verifiedAt: "2026-12-17",
    // oss.nl, "Afval inzamelen" (read 2026-12-17): the municipality collects PMD, GFT, residual waste and
    // paper itself on a fixed day each, PMD in a bag put out at the street, and sends residents to
    // MijnAfvalwijzer for the days.
    website: "https://www.oss.nl/inwoners/afval-1/afvalinzameling_oss.htm",
    types: { "plastic|pmd": "PACKAGES" }
  }),
  municipality({ id: "putten", code: "0273", name: "Putten" }),
  municipality({ id: "reuseldemierden", code: "1667", name: "Reusel-De Mierden" }),
  municipality({ id: "rhenen", code: "0340", name: "Rhenen" }),
  municipality({ id: "rijssenholten", code: "1742", name: "Rijssen-Holten" }),
  municipality({ id: "roerdalen", code: "1669", name: "Roerdalen" }),
  entry({
    id: "roermond",
    name: "Van Kaathoven",
    website: "https://www.roermond.nl/afval-inzameling",
    verifiedAt: "2026-12-29",
    served: [],
    excluded: [{
      municipality: m("0957", "Roermond"),
      reason: "On 29 December 2026, one sampled Roermond calendar had 2026 pickups only. Check https://www.mijnafvalwijzer.nl for your address."
    }],
    types: {},
    sources: ["https://www.roermond.nl/afval-inzameling"]
  }),
  // Admitted for homes with their own bins only, the owner's decision of 15 December 2026 (see VERIFICATION.md).
  entry({
    id: "rotterdam",
    name: "Gemeente Rotterdam",
    website: ROTTERDAM_PAGE,
    verifiedAt: ROTTERDAM_VERIFIED,
    served: [m("0599", "Rotterdam")],
    excluded: [],
    unlisted: [{
      municipality: m("0599", "Rotterdam"),
      listed: "homes with their own bins (kliko's) only",
      reason:
        "Rotterdam publishes collection days on MijnAfvalwijzer only for homes with their own bins (kliko's). " +
        "Rotterdam gives two reasons an address is not on it: the home uses neighbourhood containers (wijkcontainers) " +
        "for residual waste, GFT and paper, which are emptied when their sensor says they are full, on no fixed days; " +
        "or the address is a business or shop. Kliko cannot tell which applies here. Nearby containers: " +
        `${ROTTERDAM_CONTAINERS}. See ${ROTTERDAM_PAGE}.`,
      note:
        "Rotterdam's calendar lists only what is collected from this home's own bins (kliko's). Glass and textiles " +
        "always go to neighbourhood containers (wijkcontainers), and so does any other waste type not listed here " +
        `(paper or GFT in some streets): those are emptied when full, on no fixed days. Map: ${ROTTERDAM_CONTAINERS}.`
    }],
    types: {},
    sources: [APP_LISTING, ROTTERDAM_PAGE, ROTTERDAM_CONTAINERS]
  }),
  municipality({ id: "smallingerland", code: "0090", name: "Smallingerland" }),
  // stadskanaal.nl/inwoners/afval/kalender links MijnAfvalwijzer and a printable 2027 calendar (read 2026-12-17).
  municipality({ id: "stadskanaal", code: "0037", name: "Stadskanaal", verifiedAt: "2026-12-17" }),
  // tynaarlo.nl/afval/afvalinzameling links "de afvalkalender 2026/2027 op Mijnafvalwijzer.nl" (read 2026-12-24). A page
  // whose heading names no town and which has no calendar answers "cannot read", never "no pickups": the owner's
  // decisions of 24 December 2026, for Tynaarlo only, bounded in the live test (see VERIFICATION.md, "Tynaarlo").
  // Its paper is collected by local clubs, and no sampled page has a paper day: Kliko says so (`uncarried`).
  municipality({
    id: "tynaarlo",
    code: "1730",
    name: "Tynaarlo",
    website: "https://www.tynaarlo.nl/afval/afvalinzameling",
    uncarried: {
      types: ["PAPER"],
      note: "Tynaarlo's calendar on MijnAfvalwijzer has no paper days: local clubs and associations collect old paper " +
        "in Tynaarlo, and Kliko does not know their days. The Gemeente Tynaarlo lists the clubs, and their days where known: " +
        "https://www.tynaarlo.nl/afval/afvalinzameling."
    },
    verifiedAt: "2026-12-25"
  }),
  municipality({
    id: "veendam",
    code: "0047",
    name: "Veendam",
    website: "https://www.veendam.nl/Onderwerpen/Afval/Afvalinzameling",
    verifiedAt: "2026-12-21"
  }),
  municipality({ id: "veldhoven", code: "0861", name: "Veldhoven" }),
  municipality({ id: "waalwijk", code: "0867", name: "Waalwijk", website: "https://www.waalwijk.nl/afvalwijzer" }),
  municipality({ id: "westerkwartier", code: "1969", name: "Westerkwartier" }),
  // Zevenaar's Uitvoeringsbesluit 2021 (CVDR661814, article 2) names Reinigingsdienst De Liemers as the collector
  // of residual waste, GFT, PMD and paper. The site answers Zevenaar's addresses with RDL's days; the app listing
  // does not name Zevenaar and zevenaar.nl answered 403 (left unread), so the site itself is the source.
  entry({
    id: "zevenaar",
    name: "Reinigingsdienst De Liemers",
    website: HOST,
    verifiedAt: "2026-12-18",
    served: [m("0299", "Zevenaar")],
    excluded: [],
    types: {},
    sources: [HOST, "https://lokaleregelgeving.overheid.nl/CVDR661814"]
  }),
  // zoetermeer.nl/afvalkalender redirects to MijnAfvalwijzer (checked 2026-12-17). GSD's API names a `zoetermeer`
  // tenant, but the municipality does not send residents there (packages/afvalinfolijn/VERIFICATION.md).
  municipality({ id: "zoetermeer", code: "0637", name: "Zoetermeer", verifiedAt: "2026-12-17" }),
  municipality({
    id: "zoeterwoude",
    code: "0638",
    name: "Zoeterwoude",
    // The page's own waste guide (checked 2026-12-12): chemical waste is handed in on set Wednesdays.
    types: { "kca|klein chemisch afval": "MOBILE_DROP_OFF" }
  })
]
