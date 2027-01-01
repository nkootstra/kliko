/**
 * The organisations on 21south's BurgerPortaal, and the municipalities Kliko
 * answers for through each.
 *
 * BurgerPortaal is one data API for many collectors; each is an organisation
 * with its own id (`organisationId`), its own stream codes and its own
 * public calendar page on 21south's portal (`website`). The ids are the ones
 * 21south's own apps and portal use, checked against the live API in December
 * 2026: every sampled address came back with the CBS code of the municipality
 * PDOK puts it in (see `VERIFICATION.md`).
 *
 * A municipality is listed under `served` only after the live test proved it
 * (see `VERIFICATION.md`); until then an organisation serves none and is
 * never asked anything. `codes` is the organisation's own table of stream
 * codes (see `schemas/PickupType.ts`): a code not in it is "check with your
 * collector". `emptyCalendar` says what an address with no pickup at all
 * means: `NoKerbside` only once the live test showed that such addresses use
 * shared containers and their neighbours' calendars are published; until
 * then (`Unproven`) it is answered as unavailable, never as "no pickups" (the
 * owner's condition).
 *
 * Decoded with {@link Registry} when this module loads, so a typo fails at
 * startup and in the tests, never per request.
 */
import { Municipality, PlainDate, PutOut } from "@kliko/core"
import * as Schema from "effect/Schema"
import { Rule } from "./schemas/PickupType.ts"

const HttpsUrl = Schema.String.check(Schema.isPattern(/^https:\/\/\S+$/, { expected: "an https URL" }))

/**
 * A served municipality this organisation takes over on a known date (see `Collector.Start` in the core):
 * never routed there before `firstDay`, and none of its days before then shown.
 */
export const Start = Schema.Struct({
  municipality: Municipality.Municipality,
  /** The first day this collector collects there. */
  firstDay: PlainDate.PlainDate,
  /** Who collects until then, when no collector in Kliko does, and where residents find its calendar. */
  previous: Schema.optionalKey(Schema.Struct({
    collector: Schema.NonEmptyString,
    website: HttpsUrl
  }))
})
export interface Start extends Schema.Schema.Type<typeof Start> {}

/**
 * A served municipality whose portal may stop listing a home's bins before the home's Christmas-tree day, though
 * nothing says their collection ends, the owner's decision (see `operations/endsBeforeTree.ts`). Every regular bin (a kerbside
 * type other than the tree) whose last listed day comes before the home's last listed tree day comes back beside its
 * days as a collection without further days (`no_further_days`): "check with the collector or the municipality", never
 * silence. Judged on the listing alone, never on another year, so it holds once the portal lists from New Year only.
 * A bin the listing leaves out altogether gets nothing: Kliko can't tell it from a bin the home never had.
 *
 * If the portal lists next year's tree day before that year's bins (December's listing with January's tree day, and
 * the bins of the new year not yet published), every bin at every home of the municipality ends before it and is
 * marked: true, the calendar runs on past their last days, but shown at every home until the bins are published.
 *
 * Part of the entry's cache version: declaring it changes the answers stored for that organisation only.
 */
export const EndsBeforeTree = Schema.Struct({ municipality: Municipality.Municipality })
export interface EndsBeforeTree extends Schema.Schema.Type<typeof EndsBeforeTree> {}

export const Entry = Schema.Struct({
  /** The collector id: part of every cache key, so never change it. */
  id: Schema.Literals([
    "bar-afvalbeheer",
    "gemeente-assen",
    "bat",
    "gemeente-breda",
    "gemeente-groningen",
    "gemeente-leiden",
    "gemeente-nijkerk",
    "rmn",
    "gemeente-utrecht"
  ]),
  name: Schema.NonEmptyString,
  /** BurgerPortaal's id for the organisation. */
  organisationId: Schema.String.check(Schema.isPattern(/^\d{6,24}$/)),
  /** Where residents find the calendar themselves. */
  website: HttpsUrl,
  /** The day the served list was last proven against the live API. */
  verifiedAt: PlainDate.PlainDate,
  served: Schema.Array(Municipality.Municipality),
  excluded: Schema.Array(Municipality.Exclusion),
  starts: Schema.Array(Start),
  /** Shown with every answer: where the calendar comes from. No licence is claimed (see the README). */
  attribution: Schema.NonEmptyString,
  /** What each of this organisation's stream codes means. */
  codes: Schema.Record(Schema.String, Rule),
  /**
   * Codes that mean something else from a day on (inclusive), over `codes` for days from then: Assen's residual
   * waste takes PMD from 1 January 2027. Days before keep `codes`.
   */
  codesFrom: Schema.optionalKey(Schema.Struct({ from: PlainDate.PlainDate, codes: Schema.Record(Schema.String, Rule) })),
  /**
   * The collector's own put-out rules per stream code: `byMunicipality` for one member (its CBS code), from that
   * municipality's own source; `everywhere` for every member, only where a source says the rule is the organisation's
   * own and holds in every member. A municipality's own rule wins; a member with neither shows none. Never one
   * member's rule for another (Tilburg's 20.00 for Goirle, say).
   */
  putOut: Schema.Struct({
    everywhere: Schema.Record(Schema.String, PutOut),
    byMunicipality: Schema.Record(Schema.String, Schema.Record(Schema.String, PutOut))
  }),
  /** What an address with no pickup at all means (see the module comment). */
  emptyCalendar: Schema.Literals(["NoKerbside", "Unproven"]),
  /**
   * Served municipalities whose portal may list nothing ahead for a home but its Christmas-tree day, the owner's
   * decision (`Coverage.treeDayOnly` in the core): such a home's answers say Kliko knows no bin day for it, never
   * "nothing goes out". Read when the question is answered, so it is not part of the cache version.
   */
  treeDayOnly: Schema.optionalKey(Schema.Array(Municipality.TreeDayOnly)),
  /** Served municipalities whose portal may stop listing a home's bins before its tree day ({@link EndsBeforeTree}). */
  endsBeforeTree: Schema.optionalKey(Schema.Array(EndsBeforeTree))
})
export interface Entry extends Schema.Schema.Type<typeof Entry> {}

export const Registry = Schema.NonEmptyArray(Entry)
export type Registry = typeof Registry.Type

/** The day the organisation ids were checked against the live API. */
export const CHECKED = "2026-12-15"

/** The day RMN's municipalities were last proven against the live API. */
const RMN_VERIFIED = "2026-12-16"

/** RMN's stream codes, each from RMN's own description of its bins (see VERIFICATION.md, "RMN"). */
const RMN_CODES = {
  REST: "GREY",
  GFT: "GREEN",
  PAPIER: "PAPER",
  PMD: "PACKAGES",
  // RMN's portal names this code's one day a year "Kerstboom"; no rmn.nl page describes the collection, so it
  // stays "check with your collector", under RMN's own label rather than the code.
  "Grof Groen": { unverified: "Kerstboom" }
} as const

/** The day BAT's municipalities were last proven against the live API. */
const BAT_VERIFIED = "2026-12-16"

/**
 * BAT's stream codes, each with the name BAT's own portal shows for it (see VERIFICATION.md, "BAT"). Tilburg's homes
 * have two two-compartment bins, each emptied as one: "Rest/GFTe" (residual waste and GFT) and "Papier/PMD", so
 * neither is one core type and each is a kerbside collection under BAT's own name. "Groenafval" is the extra garden
 * waste container Tilburg gives households that ask for one (Uitvoeringsbesluit 2026, art. 4d). Oisterwijk keeps one
 * bin per stream ("Restafval Oisterwijk", "GFT Oisterwijk", "Papier Oisterwijk", "PMD Oisterwijk"). The portal's
 * "Kerstbomen" has no Tilburg rule saying where the trees go, so it stays "check with your collector".
 */
const BAT_CODES = {
  "REST-GFTe": { kerbside: "Rest/GFTe" },
  "PAPIER-PMD": { kerbside: "Papier/PMD" },
  // The portal's "Kerstbomen": no Tilburg rule says the trees are collected at the door, so "check with your collector".
  KERSTBO: { unverified: "Kerstbomen" },
  "REST-O": "GREY",
  "GFT-O": "GREEN",
  "PAPIER-O": "PAPER",
  "PMD-O": "PACKAGES",
  // Goirle's own codes (CVDR737615, art. 5.1 a): residual waste (ii) and GFT (i), each in its own bin.
  REST: "GREY",
  GFTe: "GREEN"
} as const

/**
 * Goirle's put-out rule (Uitvoeringsbesluit Afvalstoffenverordening Goirle 2025, CVDR737615, art. 8 lid 9): out from
 * 20:00 the evening before, and before 07:30 on the day at the latest. Quoted as written ("vóor" included).
 */
const GOIRLE_PUT_OUT = {
  from: "EveningBefore",
  earliest: "20:00",
  instruction:
    "Art. 8 lid 9: \"De rolcontainers worden aangeboden op de in het eerste lid aangegeven inzameldag tussen 20:00 uur " +
    "op de dag onmiddellijk voorafgaand aan de inzameldag en het tijdstip van komst van de inzamelaar op de " +
    "inzameldag, doch in ieder geval vóor 07:30 uur.\""
} as const

/**
 * Tilburg's put-out rule (Uitvoeringsbesluit 2026 Afvalstoffenverordening gemeente Tilburg 2019, art. 8): out from
 * 20.00 the evening before, and by 07.30 on the day at the latest. Oisterwijk states none for BAT yet.
 */
const TILBURG_PUT_OUT = {
  from: "EveningBefore",
  earliest: "20:00",
  instruction:
    "Art. 8 b: \"Inzamelmiddelen mogen de avond voor de vastgestelde inzameldag vanaf 20.00 uur op de juiste wijze worden " +
    "aangeboden.\" Art. 8 a: \"Inzamelmiddelen moeten worden aangeboden op de vastgestelde inzameldag zoals aangegeven in de " +
    "afvalkalender en op de website van de gemeente Tilburg om uiterlijk 07.30 uur.\""
} as const

const portal = (slug: string) => `https://21burgerportaal.mendixcloud.com/p/${slug}/landing/`

const attribution = (name: string) =>
  `Calendar from ${name} through 21south's BurgerPortaal, read by Kliko. Kliko is not affiliated with either.`

/** No put-out rule anywhere: no source states one. */
const NO_PUT_OUT = { everywhere: {}, byMunicipality: {} }

const organisation = (
  fields:
    & Pick<Entry, "id" | "name" | "organisationId" | "website">
    & Partial<Pick<Entry, "codes" | "putOut">>
    & Partial<Pick<typeof Entry.Encoded, "excluded">>
) => ({
  ...fields,
  verifiedAt: CHECKED,
  served: [],
  excluded: fields.excluded ?? [],
  starts: [],
  attribution: attribution(fields.name),
  codes: fields.codes ?? {},
  putOut: fields.putOut ?? NO_PUT_OUT,
  emptyCalendar: "Unproven" as const
})

/** Assen's Uitvoeringsbesluit 2022 (CVDR671880), art. 6 under f: from 20.00 the evening before, for every collection. */
const assenPutOut: PutOut = {
  from: "EveningBefore",
  instruction:
    "Inzamelmiddelen mogen, mits goed gesloten, de avond voor de vastgestelde inzameldag vanaf 20.00 uur op de juiste wijze worden aangeboden.",
  earliest: "20:00"
}

/**
 * Altena's Uitvoeringsbesluit Afvalstoffenverordening 2026 (CVDR763103), art. 6.1 under a and b: from 20.00 the evening
 * before, out before 07.30 on the day. It governs every `inzamelmiddel` (art. 1 b: a minicontainer or a PBD bag).
 */
const altenaPutOut: PutOut = {
  from: "EveningBefore",
  instruction:
    "Art. 6.1 b: \"inzamelmiddelen mogen, mits goed gesloten, de avond voor de vastgestelde inzameldag vanaf 20.00 uur op " +
    "de juiste wijze worden aangeboden\". Art. 6.1 a: \"inzamelmiddelen moeten worden aangeboden op de voor het " +
    "betreffende perceel vastgestelde inzameldag zoals aangegeven in de afvalkalender/afval-app vóór 7.30 uur.\"",
  earliest: "20:00"
}

/**
 * Moerdijk's Nadere regels afvalstoffen (CVDR657851, version 3, in force since 18 September 2025), art. 6.1 under b and
 * a: not before 21.00 the evening before, out by 07.00 on the day. It governs every `inzamelmiddel` (the
 * Afvalstoffenverordening's art. 1: a bag or a (mini)container, among others), for every home, with no area exception.
 */
const moerdijkPutOut: PutOut = {
  from: "EveningBefore",
  instruction:
    "Art. 6.1 b: \"Op bij sub a van dit artikel bedoelde percelen mogen de daarvoor aangewezen inzamelmiddelen niet " +
    "worden aangeboden vóór 21.00 uur de avond voor de vastgestelde inzameldag\". Art. 6.1 a: \"Inzamelmiddelen " +
    "moeten worden aangeboden op de voor het betreffende perceel vastgestelde inzameldag zoals aangegeven in de " +
    "afvalwijzer uiterlijk om 07.00 uur.\"",
  earliest: "21:00"
}

/**
 * BAR's members' Uitvoeringsbesluiten Afvalstoffenverordening 2026, art. 8 under a and b, for minicontainers: from
 * 20.00 the evening before in Barendrecht (gmb-2025-563299) and Albrandswaard (CVDR752727), from 22.00 in Ridderkerk
 * (CVDR752587), out before 7.30. The three texts are the same apart from the hour.
 */
const barPutOut = (hour: "20.00" | "22.00"): PutOut => ({
  from: "EveningBefore",
  instruction: `Art. 8 b: "minicontainers mogen, mits goed gesloten, de avond voor de vastgestelde inzameldag vanaf ${hour} ` +
    "uur op de juiste wijze worden aangeboden\". Art. 8 a: \"minicontainers moeten op de vastgestelde inzameldag voor " +
    "7.30 uur worden aangeboden\".",
  earliest: hour.replace(".", ":")
})

/** Groningen's Uitvoeringsbesluit 2025 (CVDR731221), art. 9.2: from 21.00 the evening before, out before 07.00 on the day. */
const groningenPutOut: PutOut = {
  from: "EveningBefore",
  instruction:
    "De inzamelmiddelen moeten worden aangeboden op de vastgestelde inzameldag voor 07.00 uur (dit geldt niet voor huisvuilzakken die in ondergrondse containers worden gedeponeerd) en mogen vanaf 21.00 uur voorafgaande aan de inzameldag aan de weg worden gezet.",
  earliest: "21:00"
}

/**
 * Leiden's put-out rule for its bins (gemeente.leiden.nl, "Ophaalschema afval", read on 24 December 2026): on the day
 * itself, before 7.00. The page names the morning, so never the evening before.
 */
const leidenPutOut: PutOut = {
  from: "SameDay",
  instruction: "Zet uw container op de ophaaldag in de ochtend vóór 7.00 uur buiten."
}

/** Leiden's rule for Christmas trees (gemeente.leiden.nl, "Ophalen van kerstbomen", read on 24 December 2026). */
const leidenTreePutOut: PutOut = {
  from: "SameDay",
  instruction: "Zet uw kerstboom op de aangegeven ophaaldag in de ochtend vóór 7.30 uur buiten. Plaats de boom naast de " +
    "stalen plaat van de ondergrondse container voor restafval of op de aanbiedplek van de minicontainers."
}

/** The day Nijkerk's admission run compared it with its printed calendar for 2027. */
const NIJKERK_VERIFIED = "2026-12-17"

export const entries: Registry = Schema.decodeSync(Registry)([
  {
    ...organisation({
      id: "bar-afvalbeheer",
      name: "BAR-Afvalbeheer",
      organisationId: "138204213564933497",
      website: portal("afvalbeheer")
    }),
    served: [{ code: "0489", name: "Barendrecht" }, { code: "0613", name: "Albrandswaard" }, { code: "0597", name: "Ridderkerk" }],
    // Each code as the portal names it, and the bin the three municipalities' Uitvoeringsbesluiten
    // Afvalstoffenverordening 2026 (Barendrecht gmb-2025-563299, Albrandswaard CVDR752727, Ridderkerk
    // CVDR752587) assign it in art. 6: GFT and paper each in their own minicontainer; residual waste in a
    // minicontainer that takes PMD too, since art. 5 sorts PMD out of residual waste afterwards ("PMD + restafval").
    // The mobile drop-off station is "check with your collector": no rule of the three says where or when it stands.
    // Each served member's own put-out rule (art. 8, for its three minicontainers): Barendrecht and Albrandswaard
    // from 20.00 the evening before, Ridderkerk from 22.00 (see VERIFICATION.md, "BAR-Afvalbeheer"). Never on the
    // drop-off station.
    codes: {
      GFT: "GREEN",
      OPK: "PAPER",
      PMDREST: "GREY_PACKAGES",
      MAAS: { unverified: "Mobiel afvalaanbiedstation" }
    },
    putOut: {
      everywhere: {},
      byMunicipality: {
        "0489": { GFT: barPutOut("20.00"), OPK: barPutOut("20.00"), PMDREST: barPutOut("20.00") },
        "0613": { GFT: barPutOut("20.00"), OPK: barPutOut("20.00"), PMDREST: barPutOut("20.00") },
        "0597": { GFT: barPutOut("22.00"), OPK: barPutOut("22.00"), PMDREST: barPutOut("22.00") }
      }
    }
  },
  {
    ...organisation({
      id: "gemeente-assen",
      name: "Gemeente Assen",
      organisationId: "138204213565303512",
      website: portal("assen")
    }),
    verifiedAt: "2026-12-17",
    served: [{ code: "0106", name: "Assen" }],
    // Each code as the portal names it, and the bin Assen's Uitvoeringsbesluit Afvalstoffenverordening
    // 2022 (CVDR671880) assigns it in art. 4: residual waste in the grey bin (a), GFT in the green bin
    // (b), paper in the blue bin (e, which takes PMD too), PMD in the orange-lid bin or PMD bags (f, g).
    // Any other code is "check with your collector" (see VERIFICATION.md).
    codes: { REST: "GREY", GFT: "GREEN", PAPIER: "PAPER", PMD: "PACKAGES" },
    // From 1 January 2027 Assen stops collecting PMD apart: it goes in the grey bin with residual waste and is
    // sorted out after collection (nascheiding), and the grey bin goes every two weeks. Reported by RTV Drenthe
    // (27 November 2026), assenstad.nl (28 November), regioonline.nl (29 November) and afvalgids.nl (30 November)
    // on the council's decision; Assen's own pages refuse Kliko (see VERIFICATION.md, "PMD in the grey bin from 2027").
    codesFrom: { from: "2027-01-01", codes: { REST: "GREY_PACKAGES" } },
    putOut: { everywhere: {}, byMunicipality: { "0106": { REST: assenPutOut, GFT: assenPutOut, PAPIER: assenPutOut, PMD: assenPutOut } } }
  },
  // BAT: Tilburg, and Oisterwijk from 4 January 2027 (see VERIFICATION.md, "BAT").
  {
    id: "bat",
    name: "BAT (Brabants Afval Team)",
    organisationId: "452048812597339353",
    // Oisterwijk's own page links BAT's calendar here, and BAT's app is `…burgerportaal.tilburg.prod`.
    website: portal("tilburg"),
    verifiedAt: BAT_VERIFIED,
    served: [
      { code: "0855", name: "Tilburg" },
      // From its first day only (`starts` below).
      { code: "0824", name: "Oisterwijk" },
      { code: "0785", name: "Goirle" }
    ],
    excluded: [],
    starts: [{
      municipality: { code: "0824", name: "Oisterwijk" },
      firstDay: "2027-01-04",
      // oisterwijk.nl/afval/afvalkalender: Afvalstoffendienst collects "tot en met 3 januari 2027", through its own
      // app; Kliko leaves Oisterwijk out at Afvalstoffendienst (Opzet), so it is named, not read.
      previous: { collector: "Afvalstoffendienst", website: "https://www.oisterwijk.nl/afval/afvalkalender" }
    }],
    attribution: attribution("BAT (Brabants Afval Team)"),
    codes: BAT_CODES,
    // Each member's own rule: Tilburg's and Goirle's. Oisterwijk states none for BAT yet.
    putOut: {
      everywhere: {},
      byMunicipality: {
        "0855": { "REST-GFTe": TILBURG_PUT_OUT, "PAPIER-PMD": TILBURG_PUT_OUT },
        "0785": { REST: GOIRLE_PUT_OUT, GFTe: GOIRLE_PUT_OUT, "PAPIER-PMD": GOIRLE_PUT_OUT }
      }
    },
    emptyCalendar: "Unproven" as const
  },
  {
    ...organisation({
      id: "gemeente-breda",
      name: "Gemeente Breda",
      organisationId: "452048812597352613",
      website: portal("breda")
    }),
    served: [{ code: "0758", name: "Breda" }, { code: "1959", name: "Altena" }, { code: "1709", name: "Moerdijk" }],
    // Each code as the portal names it, and the bin Breda's Nadere regels afvalstoffen Breda 2016 (CVDR398257)
    // assign it in art. 2: residual waste (a), GFT (b), paper and cardboard (c), plastic packaging and drink cartons
    // together (g); Altena's Uitvoeringsbesluit 2026 (CVDR763103) art. 4 the same, with plastic and metal packaging
    // and drink cartons in see-through bags (g). Tins come from the portal's name and Altena's art. 4 g. Christmas trees are "check with your collector": no rule says they are collected at the
    // door. Put-out rules: Altena's own (art. 6.1, every bin and bag). None for Breda: its 21.00 (art. 5 a) does not
    // hold in the city centre (art. 5 d), and Kliko cannot tell a city-centre address. Moerdijk's own (art. 6.1,
    // every bin and bag) (see VERIFICATION.md, "Gemeente Breda").
    codes: {
      REST: "GREY",
      "GFT+E": "GREEN",
      OPK: "PAPER",
      PBD: "PACKAGES",
      KERSTBOMEN: { unverified: "Kerstbomen" }
    },
    putOut: {
      everywhere: {},
      byMunicipality: {
        "1959": { REST: altenaPutOut, "GFT+E": altenaPutOut, OPK: altenaPutOut, PBD: altenaPutOut },
        "1709": { REST: moerdijkPutOut, "GFT+E": moerdijkPutOut, OPK: moerdijkPutOut, PBD: moerdijkPutOut }
      }
    }
  },
  {
    ...organisation({
      id: "gemeente-groningen",
      name: "Gemeente Groningen",
      organisationId: "452048812597326549",
      website: portal("groningen")
    }),
    // Left out: its admission run of 17 December 2026 failed (see VERIFICATION.md, "Gemeente Groningen"). The code
    // table and put-out rules stay, for a later admission.
    excluded: [{
      municipality: { code: "0014", name: "Groningen" },
      reason: "6 of 60 sampled homes list days in 2026 and none in 2027, and 20 of 60 have only chemical-waste or " +
        "Christmas-tree days"
    }],
    // Each code as the portal names it, and the stream Groningen's Uitvoeringsbesluit
    // Afvalstoffenverordening 2025 (CVDR731221) assigns a household's own bin in art. 6.2: GFT (b),
    // paper (c). `RESTAFVAL` is shown under the portal's own name, "Restafval & Plastic": its bin takes
    // residual waste (a) and plastic, and nothing says it takes cans or drink cartons, so it is neither
    // plain residual waste nor residual waste with all packaging. `KCA` (handed in at listed addresses, art. 6.4) and `KERSTBOMEN`
    // have no source that they are collected at the door: "check with your collector" (see
    // VERIFICATION.md).
    codes: { RESTAFVAL: { kerbside: "Restafval & Plastic" }, GFT: "GREEN", PAPIER: "PAPER" },
    putOut: { everywhere: {}, byMunicipality: { "0014": { RESTAFVAL: groningenPutOut, GFT: groningenPutOut, PAPIER: groningenPutOut } } }
  },
  // Leiden: its organisation id from the public GitHub project GraafG/assen-afvalmonitor (docs/api.md, "Organisation IDs",
  // at 8b96f8616a9f9a326732b682715fca9d9d26eb39), on the owner's decision of 24 December 2026 (see VERIFICATION.md,
  // "Gemeente Leiden"). The survey and the admission run of 27 December 2026 dated its four codes, and no other.
  {
    ...organisation({
      id: "gemeente-leiden",
      name: "Gemeente Leiden",
      organisationId: "452048812597352136",
      website: portal("leiden")
    }),
    served: [{ code: "0546", name: "Leiden" }],
    verifiedAt: "2026-12-27",
    // Each code, and the bin Leiden's Verzameluitvoeringsbesluit (CVDR671427), Besluit IV, assigns the stream: GFT,
    // paper and residual waste each in their own minicontainer. Residual waste takes plastic, cans and drink cartons
    // too, sorted out afterwards (gemeente.leiden.nl, "Restafval en plastic"). Christmas trees are collected in the
    // street, one day per neighbourhood (gemeente.leiden.nl, "Ophalen van kerstbomen").
    codes: { REST: "GREY_PACKAGES", GFT: "GREEN", PAPIER: "PAPER", KERSTBOOM: "TREE" },
    putOut: {
      everywhere: {},
      byMunicipality: { "0546": { REST: leidenPutOut, GFT: leidenPutOut, PAPIER: leidenPutOut, KERSTBOOM: leidenTreePutOut } }
    },
    // The owner's decision of 25 December 2026: the portal lists from today, and some homes' 2027 bins may not be
    // published yet, so a home may show only its Christmas-tree day. Such a home, with no regular bin day ahead, is
    // told Kliko can confirm none (`no_bin_day_confirmed`), never that nothing goes out.
    treeDayOnly: [{ municipality: { code: "0546", name: "Leiden" } }]
  },
  // Nijkerk: its organisation id from two public Home Assistant integrations, compared with Nijkerk's printed calendar
  // for 2027. Left out: its admission run of 17 December 2026 failed (see VERIFICATION.md, "Gemeente Nijkerk"). The code
  // table stays, for a later admission.
  {
    ...organisation({
      id: "gemeente-nijkerk",
      name: "Gemeente Nijkerk",
      organisationId: "138204213565304094",
      // Nijkerk's own calendar page: it links the municipality's app and its printed calendar, not the portal.
      website: "https://www.nijkerk.eu/afvalkalender",
      excluded: [{
        municipality: { code: "0267", name: "Nijkerk" },
        reason: "BurgerPortaal's Nijkerk 2027 data disagreed between runs on 17 and 18 December 2026 (GFT in week 35; 3 of " +
          "30 random homes with no days in one run, none in two others); not admitted until it is consistent; rechecked " +
          "from 21 December 2026"
      }]
    }),
    verifiedAt: NIJKERK_VERIFIED,
    // Each code, and the stream Nijkerk's Afvalstoffenbesluit 2014 (CVDR336045, version 4) assigns it: residual waste
    // in a grey minicontainer or Nijkerk's bags (art. 4.2 a), GFT in a minicontainer (art. 4.1), PMD in a PMD container
    // or PMD bag (art. 3 e, 4.3: plastic packaging, drink cartons and tins), chemical waste handed over at the
    // chemokar or the Milieustraat, never at the kerb (art. 6.2 g). Christmas trees: Nijkerk's printed calendar for
    // 2027, "Ophaaldag kerstbomen … op de vaste inzameldag".
    codes: { REST: "GREY", GFT: "GREEN", PMD: "PACKAGES", KST: "TREE", KCA: "MOBILE_DROP_OFF" },
    // No put-out rule. The Afvalstoffenbesluit's art. 7 a and b allow bins from 20.00 the evening before, but not bags
    // ("anders dan huisvuilzakken"), and residual waste and PMD may go out in bags (art. 4.2 a, 4.3); a GFT bin may stand
    // in a shared enclosure (art. 5.3 b). No one rule holds for every address (see VERIFICATION.md, "Gemeente Nijkerk").
    putOut: NO_PUT_OUT
  },
  // RMN: its six member municipalities, and Houten from 1 January 2027 (see VERIFICATION.md, "RMN").
  {
    id: "rmn",
    name: "RMN (Reinigingsbedrijf Midden Nederland)",
    organisationId: "138204213564933597",
    website: portal("rmn"),
    verifiedAt: RMN_VERIFIED,
    served: [
      { code: "0308", name: "Baarn" },
      { code: "0312", name: "Bunnik" },
      { code: "0353", name: "IJsselstein" },
      { code: "0356", name: "Nieuwegein" },
      { code: "0342", name: "Soest" },
      { code: "0355", name: "Zeist" },
      // From its first day only (`starts` below).
      { code: "0321", name: "Houten" }
    ],
    excluded: [],
    starts: [{
      municipality: { code: "0321", name: "Houten" },
      firstDay: "2027-01-01",
      // rmn.nl/houten: "Tot en met 31 december 2026 blijft de huidige afvalinzamelaar het afval ophalen" (PreZero,
      // named on the same page); Houten's own calendar page points to that calendar until then.
      previous: { collector: "PreZero", website: "https://www.houten.nl/afval/afvalkalender" }
    }],
    attribution: attribution("RMN (Reinigingsbedrijf Midden Nederland)"),
    // rmn.nl/over-afval/huis-aan-huis-inzameling lists RMN's four bins at the door: "Papier en karton", "PMD",
    // "GFT" and "Restafval" (rmn.nl/baarn-pmd: "PMD staat voor plastic, metaal en drankkartons"). Any other code
    // (`Grof Groen`, which RMN's portal calls "Kerstboom") is "check with your collector": no RMN page describes it.
    codes: RMN_CODES,
    // RMN states no time to put a bin out (only for pruning wood and bulky waste, both by appointment).
    putOut: NO_PUT_OUT,
    emptyCalendar: "Unproven" as const
  },
  organisation({
    id: "gemeente-utrecht",
    name: "Gemeente Utrecht",
    organisationId: "452048812597339479",
    website: portal("utrecht"),
    // Left out, the owner's decision pending (see VERIFICATION.md, "Gemeente Utrecht"). The code table stays, for
    // when it is admitted.
    excluded: [{
      municipality: { code: "0344", name: "Utrecht" },
      reason: "3 of 56 sampled homes list days this year only, above the 1 in 30 allowed, and empty calendars would be " +
        "answered \"unavailable\"; the owner's decision is pending"
    }],
    // Utrecht's own stream table, as its calendar portal lists it (code, name): GFT "Groente-, fruit-
    // etensresten en tuinafval" (gfe+t), PK "Papier en Karton", RST "Restafval", KERST "Kerstbomen".
    // Its other codes (GFE, TEX, GLS, EPS, KGA, GROF, SNOEI, MIL, AS, FRIT, WB) are drop-off points or
    // appointments and have never been dated in a sampled calendar; dated, they are "check with your collector".
    codes: { GFT: "GREEN", PK: "PAPER", RST: "GREY", KERST: "TREE" }
  })
])
