/**
 * The Opzet deployments Kliko answers for, and the municipalities each serves.
 *
 * Opzet builds one waste calendar platform that many Dutch collectors and
 * municipalities run, each on its own host with the same API. A deployment is
 * identified by its host alone: no company code or key is needed. This
 * registry is an allowlist, the only place hosts come from: a municipality is
 * listed under `served` only after random addresses there resolved at that
 * deployment and had pickups in the next calendar year (see
 * `VERIFICATION.md`). Municipalities a deployment answers for but that failed
 * that check are under `excluded`, with the reason shown to people.
 *
 * Every entry is decoded with {@link Deployment} when this module loads, so a
 * typo in a host, code or date fails at startup and in the tests, never per
 * request.
 */
import { Municipality, PlainDate } from "@kliko/core"
import type * as Arr from "effect/Array"
import * as Schema from "effect/Schema"
import { IconMapping, TitleRule } from "./schemas/PickupType.ts"

/** An https origin: scheme and host, no path, no trailing slash. */
export const Host = Schema.String.check(
  Schema.isPattern(/^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+$/, { expected: "an https origin like https://example.nl" })
).pipe(Schema.brand("OpzetHost"))
export type Host = typeof Host.Type

/** The collector id: part of every cache key, so never change one. */
export const DeploymentId = Schema.String.check(Schema.isPattern(/^[a-z]+$/, { expected: "lower-case letters" }))

/** A served municipality this deployment hands over on a known date (see `Collector.Handover` in the core). */
export const Handover = Schema.Struct({
  municipality: Municipality.Municipality,
  /** The last day this collector collects there; later pickups are never shown. */
  lastDay: PlainDate.PlainDate,
  /** Who collects from the day after. */
  to: Schema.NonEmptyString,
  /** The same collector goes on: only its calendar moves to `to`'s host (see `Collector.Handover` in the core). */
  sameCollector: Schema.optionalKey(Schema.Literal(true))
})
export interface Handover extends Schema.Schema.Type<typeof Handover> {}

const HttpsUrl = Schema.String.check(Schema.isPattern(/^https:\/\/\S+$/, { expected: "an https URL" }))

/**
 * A served municipality this deployment takes over on a known date (see `Collector.Start` in the core):
 * never routed there before `firstDay`, and none of its days before then shown.
 */
export const Start = Schema.Struct({
  municipality: Municipality.Municipality,
  /** The first day this collector collects there. */
  firstDay: PlainDate.PlainDate,
  /** Who collects until then, when no collector in Kliko does, and where residents find its calendar. */
  previous: Schema.optionalKey(Schema.Struct({
    collector: Schema.NonEmptyString,
    website: HttpsUrl,
    /** Set when the collector stays and only its calendar moves: the calendar residents use until then. */
    calendar: Schema.optionalKey(Schema.NonEmptyString)
  }))
})
export interface Start extends Schema.Schema.Type<typeof Start> {}

export const Deployment = Schema.Struct({
  id: DeploymentId,
  /** The collector or municipality as residents know it. */
  name: Schema.NonEmptyString,
  host: Host,
  /** Where residents find the calendar themselves. */
  website: HttpsUrl,
  /** The day the served list was last proven against the live API. */
  verifiedAt: PlainDate.PlainDate,
  /** May be empty: a deployment whose every municipality is excluded still explains why. */
  served: Schema.Array(Municipality.Municipality),
  excluded: Schema.Array(Municipality.Exclusion),
  /** Served municipalities it hands over to another collector on a known date. */
  handovers: Schema.Array(Handover),
  /** Served municipalities it takes over on a known date. */
  starts: Schema.Array(Start),
  /** This deployment's own stream icons, over the shared table in `schemas/PickupType.ts`. */
  icons: IconMapping,
  /** Its rules by stream title, after the icons (see `TitleRule`). */
  titles: Schema.Array(TitleRule),
  /**
   * Stream icons of collections this deployment lists but has not dated yet (a new calendar without them). An
   * address with such a stream and no day for it gets it as unresolved (`not_published`), never as "not
   * collected". The live test fails with "due" once the deployment dates one, so the entry is dropped.
   */
  undated: Schema.Array(Schema.NonEmptyString),
  /** Public pages that show this deployment's calendar at this host. */
  sources: Schema.NonEmptyArray(HttpsUrl)
})
export interface Deployment extends Schema.Schema.Type<typeof Deployment> {}

const deployment = Schema.decodeSync(Deployment)

const VERIFIED = "2026-12-12"

const m = (code: string, name: string) => ({ code, name })

const noCalendars = (name: string) => `${name}'s API knows these addresses but has no pickup calendar for them.`

/** A deployment on its own host whose website is that host. */
const own = (fields: {
  readonly id: string
  readonly name: string
  readonly host: string
  readonly served: ReadonlyArray<{ readonly code: string; readonly name: string }>
  readonly excluded?: ReadonlyArray<{ readonly municipality: { readonly code: string; readonly name: string }; readonly reason: string }>
  readonly handovers?: ReadonlyArray<typeof Handover.Encoded>
  readonly starts?: ReadonlyArray<typeof Start.Encoded>
  readonly icons?: IconMapping
  readonly titles?: ReadonlyArray<TitleRule>
  readonly undated?: ReadonlyArray<string>
  readonly website?: string
  /** When this entry was proven, if not with the rest on {@link VERIFIED}. */
  readonly verifiedAt?: string
}) =>
  deployment({
    id: fields.id,
    name: fields.name,
    host: fields.host,
    website: fields.website ?? fields.host,
    verifiedAt: fields.verifiedAt ?? VERIFIED,
    served: fields.served,
    excluded: fields.excluded ?? [],
    handovers: fields.handovers ?? [],
    starts: fields.starts ?? [],
    icons: fields.icons ?? {},
    titles: fields.titles ?? [],
    undated: fields.undated ?? [],
    sources: [fields.website ?? fields.host]
  })

export const deployments: Arr.NonEmptyReadonlyArray<Deployment> = [
  own({
    id: "hvc",
    name: "HVC",
    host: "https://inzamelkalender.hvcgroep.nl",
    website: "https://www.hvcgroep.nl/afval/afvalkalender",
    served: [
      m("0482", "Alblasserdam"),
      m("0361", "Alkmaar"),
      m("0375", "Beverwijk"),
      m("0400", "Den Helder"),
      m("0505", "Dordrecht"),
      m("0498", "Drechterland"),
      m("0388", "Enkhuizen"),
      m("0396", "Heemskerk"),
      m("0531", "Hendrik-Ido-Ambacht"),
      m("1911", "Hollands Kroon"),
      m("0405", "Hoorn"),
      m("1598", "Koggenland"),
      m("0995", "Lelystad"),
      m("0420", "Medemblik"),
      m("0171", "Noordoostpolder"),
      m("0432", "Opmeer"),
      m("0590", "Papendrecht"),
      m("0441", "Schagen"),
      m("0532", "Stede Broec"),
      m("0453", "Velsen"),
      m("0852", "Waterland"),
      m("1783", "Westland"),
      m("0880", "Wormerland"),
      m("0479", "Zaanstad"),
      m("0050", "Zeewolde"),
      m("0642", "Zwijndrecht")
    ],
    excluded: [
      { municipality: m("0448", "Texel"), reason: `${noCalendars("HVC")} Ask the municipality of Texel.` },
      {
        municipality: m("0597", "Ridderkerk"),
        reason:
          `BAR-Afvalbeheer collects household waste in Ridderkerk, not HVC, and Kliko serves it through BurgerPortaal (checked 2026-12-17). ${
            noCalendars("HVC")
          } See https://www.ridderkerk.nl/direct-regelen/wonen-leefomgeving-verbouwen/leefomgeving/afval/ and https://www.bar-afvalbeheer.nl/afvalkalender.`
      }
    ]
  }),
  own({
    id: "dar",
    name: "Dar",
    host: "https://afvalkalender.dar.nl",
    served: [
      m("1945", "Berg en Dal"),
      m("0209", "Beuningen"),
      m("0225", "Druten"),
      m("0907", "Gennep"),
      m("0252", "Heumen"),
      m("0944", "Mook en Middelaar"),
      m("0268", "Nijmegen"),
      m("1734", "Overbetuwe"),
      m("0296", "Wijchen")
    ],
    // Dar takes Gennep over on 1 January 2027; Remondis collects until then and publishes the 2026 calendar
    // (gennep.nl, checked 2026-12-14). Proven at Dar ahead of the day through the live test's preview (VERIFICATION.md).
    starts: [{
      municipality: m("0907", "Gennep"),
      firstDay: "2027-01-01",
      previous: { collector: "Remondis", website: "https://gennep.afvalinfolijn.nl" }
    }]
  }),
  own({
    id: "cyclus",
    name: "Cyclus",
    host: "https://cyclusnv.nl",
    verifiedAt: "2026-12-15",
    website: "https://cyclusnv.nl/afvalkalender",
    served: [
      m("1901", "Bodegraven-Reeuwijk"),
      m("0736", "De Ronde Venen"),
      m("0513", "Gouda"),
      m("1884", "Kaag en Braassem"),
      m("0542", "Krimpen aan den IJssel"),
      m("1931", "Krimpenerwaard"),
      m("0335", "Montfoort"),
      m("0569", "Nieuwkoop"),
      m("0437", "Ouder-Amstel"),
      m("1904", "Stichtse Vecht"),
      m("0451", "Uithoorn"),
      m("0627", "Waddinxveen"),
      m("1892", "Zuidplas")
    ],
    excluded: [{
      municipality: m("0589", "Oudewater"),
      reason: "Cyclus's calendar for Oudewater ends in 2026; the Woerden calendar covers Oudewater from 2027."
    }]
  }),
  own({
    id: "gad",
    name: "GAD",
    host: "https://inzamelkalender.gad.nl",
    // Admitted 17 December 2026, once GAD published 2027 (VERIFICATION.md, "GAD, admitted 17 December 2026").
    verifiedAt: "2026-12-17",
    served: [
      m("0376", "Blaricum"),
      m("0317", "Eemnes"),
      m("1942", "Gooise Meren"),
      m("0402", "Hilversum"),
      m("0406", "Huizen"),
      m("0417", "Laren"),
      m("1696", "Wijdemeren")
    ]
  }),
  own({
    id: "denhaag",
    name: "Gemeente Den Haag",
    host: "https://huisvuilkalender.denhaag.nl",
    served: [m("0518", "'s-Gravenhage")]
  }),
  own({
    id: "alphenaandenrijn",
    name: "Gemeente Alphen aan den Rijn",
    host: "https://afvalkalender.alphenaandenrijn.nl",
    served: [m("0484", "Alphen aan den Rijn")],
    // The Mobiele Milieustraat is a truck residents bring small bulky waste to (its own text, checked
    // 2026-12-12). "Restafval" under the underground-container icon stays unmapped: its text covers both
    // the underground container and a resident's own bin put out on the day, so Kliko can't tell which.
    icons: { "busje": "MOBILE_DROP_OFF" }
  }),
  own({
    id: "best",
    name: "Gemeente Best",
    host: "https://afvalkalender.gemeentebest.nl",
    verifiedAt: "2026-12-14",
    served: [m("0753", "Best")],
    // Best's own calendar from 1 January 2027 (gemeentebest.nl/afval, "Afvalinzameling vanaf 1 januari 2027",
    // links this host); it lists no 2026 days. Until then the municipality publishes its calendar on
    // MijnAfvalwijzer (afvalbest.nl pointed there, archived April 2026; Best's 2026 days are there, checked
    // 2026-12-14), which Kliko does not serve for Best.
    starts: [{
      municipality: m("0753", "Best"),
      firstDay: "2027-01-01",
      previous: {
        collector: "Gemeente Best",
        website: "https://www.mijnafvalwijzer.nl",
        calendar: "Best's 2026 calendar on MijnAfvalwijzer"
      }
    }],
    // "Restafval" under the grey-bags icon is the grey minicontainer: "Zet de minicontainer op de
    // inzameldag uit de afvalkalender aan de straat" (the stream's own text, checked 2026-12-14).
    icons: { "zakken-grijs-rest": "GREY" }
  }),
  own({
    id: "cranendonck",
    name: "Gemeente Cranendonck",
    host: "https://afvalkalender.cranendonck.nl",
    served: [m("1706", "Cranendonck")],
    // "Papier door <club> om 18.00 uur": paper collected at the door in the resident's area from that
    // hour (each stream's own text, checked 2026-12-12); one icon per start time.
    // Except Gastel's paper container, run by a school's parents' council: "Papier door Ouderraad O.B.S. 't Lange
    // (Container) van vr 08.00 uur tot zaterdag 13.30 uur" is a container residents bring paper to. The municipality's
    // implementation decree (https://lokaleregelgeving.overheid.nl/CVDR756819/1, read 2026-12-25) names "Een
    // (tijdelijke) brengcontainer voor papier en karton (geldt alleen voor Gastel)". The whole title wins over any
    // icon; the prefixes, one per apostrophe, still hold when the hours change and leave every door round alone. Rules
    // by prefix are tried in order, so they come before "Papier door ".
    titles: [
      { equals: "Papier door Ouderraad O.B.S. 't Lange (Container) van vr 08.00 uur tot zaterdag 13.30 uur", rule: "MOBILE_DROP_OFF", overIcons: true },
      { startsWith: "Papier door Ouderraad O.B.S. 't Lange (Container)", rule: "MOBILE_DROP_OFF" },
      { startsWith: "Papier door Ouderraad O.B.S. \u2019t Lange (Container)", rule: "MOBILE_DROP_OFF" },
      { startsWith: "Papier door ", rule: "PAPER" }
    ]
  }),
  own({
    id: "lingewaard",
    name: "Gemeente Lingewaard",
    host: "https://afvalwijzer.lingewaard.nl",
    served: [m("1705", "Lingewaard")]
  }),
  own({
    id: "middelburgvlissingen",
    name: "Gemeenten Middelburg en Vlissingen",
    host: "https://afvalwijzer.middelburgvlissingen.nl",
    verifiedAt: "2026-12-14",
    served: [m("0718", "Vlissingen"), m("0687", "Middelburg")],
    // Middelburg's 2026 calendar is here; from 1 January 2027 it is on Middelburg's own host ("de huidige App
    // werkt niet meer na 1 januari 2027 voor adressen in Middelburg", https://www.middelburg.nl/afval, read
    // 2026-12-14). The handover and the start below stay after the switch: they keep December 2026 this host's, never
    // the new host's listing, and the nightly summary lists them as switched.
    handovers: [{ municipality: m("0687", "Middelburg"), lastDay: "2026-12-31", to: "Gemeente Middelburg", sameCollector: true }]
  }),
  own({
    id: "middelburg",
    name: "Gemeente Middelburg",
    host: "https://afvalwijzer.middelburg.nl",
    verifiedAt: "2026-12-14",
    served: [m("0687", "Middelburg")],
    // Takes over from the shared Middelburg and Vlissingen host above, which hands Middelburg over the day before.
    // This host ignores the year in `kalender/{year}` and returns the whole list (September 2026 to December
    // 2027); the SDK keeps each entry's own date, and the Calendar never shows a day here before the first day.
    starts: [{ municipality: m("0687", "Middelburg"), firstDay: "2027-01-01" }]
  }),
  own({
    id: "peelenmaas",
    name: "Gemeente Peel en Maas",
    host: "https://afvalkalender.peelenmaas.nl",
    served: [m("1894", "Peel en Maas")],
    // Each stream's own text, checked 2026-12-12: chemical waste goes to the chemokar on its days, and
    // Christmas trees to collection points; both are brought, not put out. "Oud ijzer" (icon `gpem-ijzer`)
    // stays unmapped: its text doesn't say whether clubs collect it at the door.
    icons: { "gpem-kca": "MOBILE_DROP_OFF", "gpem-kerstboom": "MOBILE_DROP_OFF" }
  }),
  own({
    id: "prezero",
    name: "PreZero",
    host: "https://inzamelwijzer.prezero.nl",
    served: [m("0202", "Arnhem"), m("1525", "Teylingen")],
    // Arnhem moves to ROVA on 1 July 2027 (see packages/rova/src/Registry.ts, `upcoming`). PreZero
    // lists Arnhem pickups past that day; they are not the days residents will get, so none are shown.
    handovers: [{ municipality: m("0202", "Arnhem"), lastDay: "2027-06-30", to: "ROVA" }],
    // Arnhem's "De Milieubak" is a vehicle that parks in each neighbourhood a few times a year for
    // residents to bring small bulky waste: a drop-off, not a bin (PreZero's own stream text, checked
    // 2026-12-12). "Inleveren citybin" (icon `kca-logo`): residents put their old 40-litre citybin out at
    // the road on that day to be taken away, so it is put out, under PreZero's own name.
    icons: { "suez-transport": "MOBILE_DROP_OFF", "kca-logo": "KERBSIDE" },
    excluded: [
      {
        municipality: m("0352", "Wijk bij Duurstede"),
        reason: "PreZero collects in Wijk bij Duurstede until 31 December 2026 and has no 2027 calendar. ACV collects there from 1 January 2027."
      },
      { municipality: m("1734", "Overbetuwe"), reason: `${noCalendars("PreZero")} Dar collects in Overbetuwe since 2026.` }
    ]
  }),
  own({
    id: "purmerend",
    name: "Gemeente Purmerend",
    host: "https://afvalkalender.purmerend.nl",
    served: [m("0439", "Purmerend")]
  }),
  own({
    id: "schouwenduiveland",
    name: "Gemeente Schouwen-Duiveland",
    host: "https://afvalkalender.schouwen-duiveland.nl",
    served: [m("1676", "Schouwen-Duiveland")]
  }),
  own({
    id: "sliedrecht",
    name: "Gemeente Sliedrecht",
    host: "https://afvalkalender.sliedrecht.nl",
    served: [m("0610", "Sliedrecht")],
    // "Restafval" under the underground-container icon is dated only for homes with a minicontainer: "Restafval wordt
    // uitsluitend opgehaald middels ondergrondse containers, bij huishoudens op de bedrijventerreinen en in het
    // buitengebied wordt het restafval ingezameld met minicontainers" (its own text, checked 2026-12-18). Dated in 2 of
    // 2 sampled homes on a business park or in the rural area that had it, every two weeks; in 0 of 11 elsewhere. As at
    // Geertruidenberg, a dated day is the minicontainer put out.
    icons: { "container-ondergronds-rest": "GREY" }
  }),
  own({
    id: "spaarnelanden",
    name: "Spaarnelanden",
    host: "https://afvalwijzer.spaarnelanden.nl",
    served: [m("0392", "Haarlem"), m("0473", "Zandvoort")],
    // The duobak: one bin at the door with two compartments, packaging and paper. Put out, under its own name.
    icons: { "duocontainer-line": "KERBSIDE" }
  }),
  own({
    id: "sudwestfryslan",
    name: "Gemeente Súdwest-Fryslân",
    host: "https://afvalkalender.sudwestfryslan.nl",
    served: [m("1900", "Súdwest-Fryslân")]
  }),
  own({
    id: "venray",
    name: "Gemeente Venray",
    host: "https://afvalkalender.venray.nl",
    verifiedAt: "2026-12-15",
    served: [m("0984", "Venray")]
  }),
  own({
    id: "voorschoten",
    name: "Gemeente Voorschoten",
    host: "https://afvalkalender.voorschoten.nl",
    served: [m("0626", "Voorschoten")],
    // Voorschoten's residual stream ("Restafval") uses the orange-bag icon,
    // because packaging goes in with it; elsewhere that icon means packaging.
    icons: { "blik-metaal-melkpak-drankpak-zak-oranje-plastic": "GREY" }
  }),
  own({
    id: "waalre",
    name: "Gemeente Waalre",
    host: "https://afvalkalender.waalre.nl",
    verifiedAt: "2026-12-15",
    served: [m("0866", "Waalre")],
    // Each stream's own text, checked 2026-12-15: the GRIP wagon is "een mobiele milieustraat" parked at set
    // places where residents bring small bulky waste, and chemical waste goes to the chemokar at central
    // collection points ("centrale inleverlocaties"); both are brought, not put out.
    icons: { "grip": "MOBILE_DROP_OFF", "kca": "MOBILE_DROP_OFF" }
  }),
  own({
    id: "mijnafvalzaken",
    name: "Mijn Afval Zaken (BUCH)",
    host: "https://www.mijnafvalzaken.nl",
    served: [m("0373", "Bergen (NH)"), m("0383", "Castricum"), m("0399", "Heiloo"), m("0450", "Uitgeest")]
  }),
  own({
    id: "rwm",
    name: "RWM",
    host: "https://rwm.nl",
    served: [m("0888", "Beek"), m("1711", "Echt-Susteren"), m("1883", "Sittard-Geleen"), m("0971", "Stein")]
  }),
  own({
    id: "zrd",
    name: "ZRD",
    host: "https://zrd.nl",
    served: [
      m("0677", "Hulst"),
      m("0678", "Kapelle"),
      m("1695", "Noord-Beveland"),
      m("0703", "Reimerswaal"),
      m("1714", "Sluis"),
      m("0716", "Tholen")
    ],
    // Outside the towns, one side-loader empties a two-compartment bin: GFT+E with paper, packaging or
    // residual waste (each stream's own text, checked 2026-12-12). Put out, under ZRD's own name.
    // "Restafval" moved to the icon `zak rest rest` on 17 or 18 December 2026 (before it, `kliko zak rest`, shared):
    // "Zet je restafvalcontainer op de juiste inzameldag vóór 07.30 uur op de aangewezen aanbiedplaats" (its own
    // text, checked 2026-12-18). `zak rest`, "Brandbaar afval (milieustraat)", is undated and stays unmapped.
    icons: {
      "kliko gft papier": "KERBSIDE",
      "kliko gft plastic": "KERBSIDE",
      "kliko gft rest": "KERBSIDE",
      "zak rest rest": "GREY"
    },
    // Noord-Beveland's "PMD+" is its residual bin with PMD in it, under the shared PMD icon `pet pak blik`: "In sommige
    // gemeenten wordt het PMD afval niet apart gescheiden en wordt dit samen met het restafval weggegooid (PMD+). …
    // Bied restafval op de juiste dag aan en zet de container voor 07:30 uur buiten" (its own text, checked
    // 2026-12-18). Only Noord-Beveland lists a stream titled "PMD+" (24 random homes across ZRD's six); Hulst's and
    // Sluis's "PMD" under the same icon stays packaging. The whole title, so "Buitengebied PMD+ en GFT+E" or a future
    // "PMD+ en GFT+E" keeps its icon's rule.
    titles: [{ equals: "PMD+", rule: "GREY_PACKAGES", overIcons: true }],
    excluded: [
      {
        municipality: m("0717", "Veere"),
        reason: "ZRD has published the 2027 Veere calendar for only some addresses in its API (checked 2026-12-22). See https://zrd.nl."
      },
      { municipality: m("0687", "Middelburg"), reason: `${noCalendars("ZRD")} See https://afvalwijzer.middelburg.nl.` },
      { municipality: m("0718", "Vlissingen"), reason: `${noCalendars("ZRD")} See https://afvalwijzer.middelburgvlissingen.nl.` },
      { municipality: m("1676", "Schouwen-Duiveland"), reason: `${noCalendars("ZRD")} See https://afvalkalender.schouwen-duiveland.nl.` }
    ]
  }),
  own({
    id: "afvaldriexbeter",
    name: "Afval3xBeter",
    host: "https://afval3xbeter.nl",
    served: [m("0777", "Etten-Leur")]
  }),
  own({
    id: "afvalstoffendienst",
    name: "Afvalstoffendienst",
    host: "https://afvalstoffendienst.nl",
    served: [m("1721", "Bernheze"), m("0797", "Heusden"), m("0796", "'s-Hertogenbosch"), m("0865", "Vught")],
    excluded: [{
      municipality: m("0824", "Oisterwijk"),
      reason:
        "Afvalstoffendienst collects in Oisterwijk until 3 January 2027. From 4 January 2027 BAT (Brabants Afval Team) collects there, and Kliko serves it through BurgerPortaal from that day (checked 2026-12-14). See https://www.oisterwijk.nl/afval/afvalkalender."
    }]
  }),
  own({
    id: "defryskemarren",
    name: "Gemeente De Fryske Marren",
    host: "https://afvalkalender.defryskemarren.nl",
    served: [m("1940", "De Fryske Marren")]
  }),
  own({
    id: "geertruidenberg",
    name: "Gemeente Geertruidenberg",
    host: "https://afval.geertruidenberg.nl",
    served: [m("0779", "Geertruidenberg")],
    // The Repair Café's monthly Saturday is listed with the collections; it isn't one. Residual waste is
    // dated only for the outskirts' own grey bin, put out every four weeks; in town the same stream has no
    // dates (underground containers). Both from their own text, checked 2026-12-14.
    icons: { "geertruidenberg-repairshop": "SKIP", "geertruidenberg-rest": "GREY" }
  }),
  own({
    id: "offalkalinder",
    name: "Ôffalkalinder",
    host: "https://offalkalinder.nl",
    served: [m("1891", "Dantumadiel"), m("1970", "Noardeast-Fryslân")],
    // Local clubs collect paper, each under its own icon but named the same way (their own texts, checked
    // 2026-12-12): "huis aan huis" puts it out at the street on the day; "brengcontainer" is a container
    // residents bring it to on the listed days.
    titles: [
      { startsWith: "Oud papier huis aan huis", rule: "PAPER" },
      { startsWith: "Oud papier brengcontainer", rule: "MOBILE_DROP_OFF" }
    ]
  }),
  own({
    id: "saver",
    name: "Saver",
    host: "https://saver.nl",
    served: [
      m("0748", "Bergen op Zoom"),
      m("1655", "Halderberge"),
      m("1674", "Roosendaal"),
      m("0840", "Rucphen"),
      m("0851", "Steenbergen"),
      m("0873", "Woensdrecht"),
      // Admitted 18 December 2026, once Saver had published 2027 for every sampled home (VERIFICATION.md).
      m("0879", "Zundert")
    ],
    excluded: []
  })
]
