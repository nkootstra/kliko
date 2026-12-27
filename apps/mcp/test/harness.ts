/**
 * Serves the real HTTP application in-process and connects Effect's own
 * `McpClient` to it, so tests speak the actual MCP wire protocol.
 */
import { Calendar, type Locator, Municipality, ResponseCache, SealedStore, Testing } from "@kliko/core"
import { MijnAfvalwijzer, Registry, Testing as MawTesting } from "@kliko/mijnafvalwijzer"
import { Deployment, Opzet, Testing as OpzetTesting } from "@kliko/opzet"
import { Registry as RovaRegistry, Rova, Testing as RovaTesting } from "@kliko/rova"
import { Amsterdam, Testing as AmsterdamTesting } from "@kliko/amsterdam"
import { Circulus, Registry as CirculusRegistry, Testing as CirculusTesting } from "@kliko/circulus"
import { Rd4, Testing as Rd4Testing } from "@kliko/rd4"
import { DeAfvalApp, Testing as DeAfvalAppTesting } from "@kliko/deafvalapp"
import { Afvalinfolijn, Testing as AfvalinfolijnTesting } from "@kliko/afvalinfolijn"
import { Irado, Testing as IradoTesting } from "@kliko/irado"
import { Burgerportaal, Registry as BurgerportaalRegistry, Testing as BurgerportaalTesting } from "@kliko/burgerportaal"
import { ICalendar, Testing as ICalendarTesting } from "@kliko/icalendar"
import { Reinis, Testing as ReinisTesting } from "@kliko/reinis"
import { Omrin } from "@kliko/omrin"
import { MijnAfvalhulp, Testing as MijnAfvalhulpTesting } from "@kliko/mijnafvalhulp"
import { Montferland } from "@kliko/montferland"
import { Straatbeeld, Testing as StraatbeeldTesting } from "@kliko/straatbeeld"
import { KlikoGroep, Testing as KlikoGroepTesting } from "@kliko/klikogroep"
import { Tenant, Ximmio } from "@kliko/ximmio"
import { McpClient, McpProtocol } from "effect/ai"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as HttpEffect from "effect/http/HttpEffect"
import * as Layer from "effect/Layer"
import * as KeyValueStore from "effect/persistence/KeyValueStore"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import type { Provider } from "../src/Availability.ts"
import * as Collectors from "../src/Collectors.ts"
import { GuestLimiter, makeHttpEffect } from "../src/Server.ts"
import * as Settings from "../src/Settings.ts"

export const OWNER_TOKEN = "owner-token-for-tests-0123456789abcdef"

export const settings = (overrides: Partial<Settings.Shape> = {}): Settings.Shape => ({
  cacheSecret: Redacted.make(SealedStore.CacheSecret.make("cache-secret-for-tests-0123456789abcdef")),
  authToken: Option.some(Redacted.make(OWNER_TOKEN)),
  defaultAddress: Option.some({ postCode: "0000ZZ", houseNumber: "1" }),
  ...overrides
})

const twenteMilieu = Tenant.tenants[0]

const hvc = Deployment.deployments[0]
const hvcMunicipality = hvc.served[0]!

/** HVC's in-memory Opzet, with its addresses at `0004ZZ` (an Opzet-backed address for the tools). */
export const opzetData: OpzetTesting.FakeDeployment = {
  ...OpzetTesting.defaultData,
  addresses: OpzetTesting.defaultData.addresses.map((a) => ({ ...a, postcode: "0004ZZ" }))
}

const prezero = Deployment.deployments.find((d) => d.id === "prezero")!
const arnhem = prezero.served.find((m) => m.code === "0202")!

/**
 * PreZero's in-memory Opzet, with one home at `0007ZZ 1` in Arnhem, which PreZero hands over to
 * ROVA after 30 June 2027. Like the live calendar, it lists pickups past that day.
 */
export const prezeroData: OpzetTesting.FakeDeployment = {
  host: prezero.host,
  addresses: [{ bagid: "0000070000000001", postcode: "0007ZZ", huisnummer: 1, straat: "Teststraat", woonplaats: "Testdorp", gemeenteId: 202 }],
  streams: { "0000070000000001": [{ id: 1, title: "Restafval", icon: "suez-container" }] },
  calendar: { "0000070000000001": OpzetTesting.every("2027-06-02", 14, "2027-12-31").map((date) => ({ streamId: 1, date })) }
}

const dar = Deployment.deployments.find((d) => d.id === "dar")!

/**
 * Dar's in-memory Opzet, with one home at `0015ZZ 1` in Gennep, which Dar takes over on 1 January 2027.
 * Like the live calendar, it lists days from then only.
 */
export const darData: OpzetTesting.FakeDeployment = {
  host: dar.host,
  addresses: [{ bagid: "0000150000000001", postcode: "0015ZZ", huisnummer: 1, straat: "Teststraat", woonplaats: "Testdorp", gemeenteId: 907 }],
  streams: { "0000150000000001": [{ id: 1, title: "Restafval", icon: "suez-container" }] },
  calendar: { "0000150000000001": OpzetTesting.every("2027-01-05", 14, "2027-12-31").map((date) => ({ streamId: 1, date })) }
}

const deploymentById = (id: string) => Deployment.deployments.find((d) => d.id === id)!

/**
 * The shared Middelburg and Vlissingen host, with one home at `0016ZZ 1` in Middelburg, which it hands over to
 * Middelburg's own host after 31 December 2026. It lists January 2027 days too (the live host lists none for
 * Middelburg), so the tests show days after the last day are never taken from it.
 */
export const middelburgVlissingenData: OpzetTesting.FakeDeployment = {
  host: deploymentById("middelburgvlissingen").host,
  addresses: [{ bagid: "0000160000000001", postcode: "0016ZZ", huisnummer: 1, straat: "Teststraat", woonplaats: "Testdorp", gemeenteId: 687 }],
  streams: { "0000160000000001": [{ id: 1, title: "Restafval", icon: "zak-grijs-rest" }] },
  calendar: { "0000160000000001": OpzetTesting.every("2026-12-02", 7, "2027-01-27").map((date) => ({ streamId: 1, date })) }
}

/**
 * Middelburg's own host, the same home: it ignores the year asked for and lists September 2026 through
 * December 2027, on other weekdays than the shared host, so each day shows where it came from.
 */
export const middelburgData: OpzetTesting.FakeDeployment = {
  host: deploymentById("middelburg").host,
  addresses: middelburgVlissingenData.addresses,
  streams: middelburgVlissingenData.streams,
  calendar: { "0000160000000001": OpzetTesting.every("2026-09-04", 7, "2027-12-31").map((date) => ({ streamId: 1, date })) },
  ignoresYear: true
}

/**
 * Best's own host, with one home at `0017ZZ 1` in Best, which it serves from 1 January 2027: it lists 2027 only,
 * and lists paper with no day, as the live host did until 23 December 2026.
 */
export const bestData: OpzetTesting.FakeDeployment = {
  host: deploymentById("best").host,
  addresses: [{ bagid: "0000170000000001", postcode: "0017ZZ", huisnummer: 1, straat: "Teststraat", woonplaats: "Testdorp", gemeenteId: 753 }],
  streams: {
    "0000170000000001": [
      { id: 1, title: "Restafval", icon: "zakken-grijs-rest" },
      { id: 2, title: "Papier en karton", icon: "doos-karton-papier" }
    ]
  },
  calendar: { "0000170000000001": OpzetTesting.every("2027-01-07", 14, "2027-12-31").map((date) => ({ streamId: 1, date })) }
}

const cure = Registry.entries[0]

/**
 * The in-memory MijnAfvalwijzer, with one address at `0005ZZ 1` (a MijnAfvalwijzer-backed address for the tools),
 * and at `0005ZZ 2` a page that lists no day at all.
 */
export const mijnAfvalwijzerSite: MawTesting.FakeSite = {
  "/nl/0005ZZ/1/": { street: "Teststraat", town: "TESTDORP", entries: MawTesting.defaultEntries },
  "/nl/0005ZZ/2/": { street: "Teststraat", town: "TESTDORP", entries: [] }
}

/**
 * The in-memory ROVA, with one address at `0006ZZ 1` (a ROVA-backed address for the tools, in Zwolle), and one at
 * `0180ZZ 1` in De Bilt, which ROVA knows and lists days for (December 2026's too), though Kliko does not route
 * De Bilt to ROVA: it is upcoming (ROVA from 1 January 2027, the owner's decision of 18 December 2026); and one at
 * `0183ZZ 1` in Oost Gelre, which the fake ROVA answers for though Kliko leaves Oost Gelre out (18 December 2026).
 */
export const rovaData: RovaTesting.FakeRova = {
  "0006ZZ:1:": { street: "Teststraat", city: "TESTDORP", rovaId: 21, entries: RovaTesting.defaultEntries, grip: RovaTesting.defaultGrip },
  "0180ZZ:1:": { street: "Teststraat", city: "TESTDORP", rovaId: 26, entries: RovaTesting.defaultEntries },
  "0183ZZ:1:": { street: "Teststraat", city: "TESTDORP", rovaId: 12, entries: RovaTesting.defaultEntries }
}
const zwolle = RovaRegistry.registry.served.find((s) => s.rovaId === 21)!.municipality

/**
 * The in-memory Circulus, in Apeldoorn: a home at `0008ZZ 1`, and a number with two units
 * (`0008ZZ 2 A` and `2 B`) whose calendars differ.
 */
export const circulusHomes: CirculusTesting.FakeCirculus = [
  { postCode: "0008ZZ", houseNumber: 1, street: "Teststraat", town: "TESTDORP", municipalityId: 2, municipality: "Apeldoorn", streams: CirculusTesting.defaultStreams },
  { postCode: "0008ZZ", houseNumber: 2, houseLetter: "A", street: "Teststraat", town: "TESTDORP", municipalityId: 2, municipality: "Apeldoorn", streams: { GFT: ["2027-01-11"] } },
  { postCode: "0008ZZ", houseNumber: 2, houseLetter: "B", street: "Teststraat", town: "TESTDORP", municipalityId: 2, municipality: "Apeldoorn", streams: { REST: ["2027-01-12"] } }
]
const apeldoorn = CirculusRegistry.registry.served.find((s) => s.circulusId === 2)!.municipality

/**
 * The in-memory Amsterdam table: a home with wheelie bins at `0009ZZ 1`, a home with
 * morning bags at `0009ZZ 2A`, a flat with only containers at `0009ZZ 3` and a
 * Weesp home at `0009ZZ 4` whose residual waste goes every 4 weeks from a week Amsterdam doesn't name.
 */
export const amsterdamTable: AmsterdamTesting.FakeAmsterdam = {
  "0009ZZ:1::": { street: "Teststraat", city: "Amsterdam", bagId: "0000000000000011", rules: AmsterdamTesting.binRules },
  "0009ZZ:2:A:": { street: "Teststraat", city: "Amsterdam", bagId: "0000000000000012", rules: AmsterdamTesting.bagRules },
  "0009ZZ:3::": { street: "Teststraat", city: "Amsterdam", bagId: "0000000000000013", rules: AmsterdamTesting.containerRules },
  "0009ZZ:4::": { street: "Teststraat", city: "Weesp", bagId: "0000000000000014", rules: AmsterdamTesting.fourWeeklyRules }
}

/**
 * The in-memory Rd4: a home in Heerlen (Rd4) at `0010ZZ 1` and one in Maastricht
 * (Gemeente Maastricht, on Rd4's platform) at `0011ZZ 1`, both with Rd4's 2026 and
 * 2027 calendar from `Testing.defaultEntries`.
 */
export const rd4Homes: Rd4Testing.FakeRd4 = {
  "0010ZZ:1:": Rd4Testing.published(Rd4Testing.defaultEntries, [2026, 2027]),
  "0011ZZ:1:": Rd4Testing.published(Rd4Testing.defaultEntries, [2026, 2027])
}

/**
 * The in-memory DeAfvalApp: a home in Helmond (Blink) at `0012ZZ 1` with the
 * default calendar, and one in Land van Cuijk at `0013ZZ 1` with Land van
 * Cuijk's own codes. At `0012ZZ 2` only the bare number has days: its unit 2A
 * is "not found" (DeAfvalApp doesn't know it). `0012ZZ 3` lists no day at all. All three postcodes hold Teststraat, Testdorp in the national
 * register, which DeAfvalApp's SDK checks every address against.
 */
export const deafvalappHomes: DeAfvalAppTesting.FakeDeAfvalApp = {
  schedules: {
    "0012ZZ:1:": DeAfvalAppTesting.defaultEntries,
    "0012ZZ:2:": DeAfvalAppTesting.defaultEntries,
    "0012ZZ:3:": [],
    "0014ZZ:1:": [
      { code: "REPAIR", date: "2027-01-05" },
      { code: "COMPOST", date: "2027-01-06" },
      { code: "SNOEIAFVAL", date: "2027-01-07" },
      { code: "PBD", date: "2027-01-08" }
    ],
    "0013ZZ:1:": [
      { code: "ZAK_BLAUW", date: "2027-01-05" },
      { code: "GFT", date: "2027-01-12" },
      { code: "PBP", date: "2027-01-06" },
      { code: "PAPIER", date: "2027-01-20" }
    ]
  },
  register: { "0012ZZ": Testing.testAddresses, "0013ZZ": Testing.testAddresses, "0014ZZ": Testing.testAddresses }
}

/**
 * The in-memory Afvalinfolijn (GSD): a home in Bergen (L) at `0020ZZ 1` and the bare
 * number `0020ZZ 3` (its unit 3B is unknown), and a home in Oosterhout at `0021ZZ 1`
 * (spelled `0021 ZZ`, as Oosterhout's answers spell postcodes). Their days run from
 * 14 December 2026 into January 2028, as the API's rolling window does. `0020ZZ 5` lists no day at all.
 */
const gsdHome = (id: number, postCode: string, houseNumber: string, days: ReadonlyArray<AfvalinfolijnTesting.FakeDay>): AfvalinfolijnTesting.FakeAddress => ({
  id, postCode, houseNumber, houseLetter: "", addition: "", street: "Teststraat", city: "Testdorp", days
})
export const afvalinfolijnHomes: AfvalinfolijnTesting.FakeAfvalinfolijn = {
  "42": {
    name: "Bergen (L)",
    streams: AfvalinfolijnTesting.BERGEN_STREAMS,
    addresses: [gsdHome(1501, "0020ZZ", "1", AfvalinfolijnTesting.bergenDays), gsdHome(1503, "0020ZZ", "3", AfvalinfolijnTesting.bergenDays), gsdHome(1505, "0020ZZ", "5", [])]
  },
  "57": {
    name: "Oosterhout",
    streams: AfvalinfolijnTesting.OOSTERHOUT_STREAMS,
    addresses: [gsdHome(1601, "0021 ZZ", "1", AfvalinfolijnTesting.oosterhoutDays)]
  }
}

/**
 * The in-memory Irado: a home in Vlaardingen at `0030ZZ 1` and one in Schiedam at
 * `0031ZZ 1`, both with Irado's calendar from `Testing.defaultEntries` (from
 * 14 December 2026 through 2027). At `0031ZZ 4` only the unit 4A-2 is known: 4
 * and 4A are "not found", as on Irado's own site. `0030ZZ 2` lists no day at all.
 */
export const iradoHomes: IradoTesting.FakeIrado = {
  "0030ZZ:1:": IradoTesting.defaultEntries,
  "0030ZZ:2:": [],
  "0031ZZ:1:": IradoTesting.defaultEntries,
  "0031ZZ:4:A-2": IradoTesting.defaultEntries
}

/**
 * The in-memory Reinis: a home in Voorne aan Zee at `0060ZZ 1`, with Reinis's
 * rounds from `Testing.defaultEvents`, published through 31 December 2027. At
 * `0060ZZ 4` only the unit 4A2 is known, and Reinis answers the bare 4 with
 * that unit: Kliko says "not found". `0060ZZ 3` is a flat Reinis says has no
 * rounds at the door, `0060ZZ 6` a home Reinis has no collection data for.
 * `0061ZZ 1` is in Nissewaard, which Kliko leaves out.
 */
const reinisPublished = { events: ReinisTesting.defaultEvents, publishedThrough: ReinisTesting.defaultPublishedThrough }
export const reinisHomes: ReinisTesting.FakeReinis = {
  homes: {
    "0060ZZ:1:": { gemeente: "Voorne aan Zee", ...reinisPublished },
    "0060ZZ:4:A2": { gemeente: "Voorne aan Zee", ...reinisPublished },
    "0060ZZ:3:": { gemeente: "Voorne aan Zee", events: [], noKerbsideRounds: true },
    "0060ZZ:6:": { gemeente: "Voorne aan Zee", events: [] },
    "0061ZZ:1:": { gemeente: "Nissewaard", ...reinisPublished }
  },
  bareChooses: { "0060ZZ:4": "A2" }
}

/** BAT's organisation id, from its registry entry. */
const batOrganisation = () => {
  const entry = BurgerportaalRegistry.entries.find((e) => e.id === "bat")
  if (entry === undefined) throw new Error("no BAT entry in the BurgerPortaal registry")
  return entry.organisationId
}

/**
 * The in-memory BurgerPortaal: its default homes, and at RMN's organisation a home at `0070ZZ 1` in Nieuwegein and one
 * at `0071ZZ 1` in Houten (RMN from 1 January 2027; PreZero, outside Kliko, until then), for which BurgerPortaal also
 * lists a December 2026 day that is never shown, and at `0070ZZ 2` a Nieuwegein home it lists without any day; and at
 * BAT's, a home at `0181ZZ 1` in Oisterwijk (BAT from 4 January 2027) and one at `0182ZZ 1` in Tilburg.
 */
export const burgerportaalHomes: BurgerportaalTesting.FakeBurgerportaal = {
  ...BurgerportaalTesting.defaultBurgerportaal,
  [BurgerportaalRegistry.entries.find((e) => e.id === "rmn")!.organisationId]: [
    {
      postCode: "0070ZZ",
      houseNumber: 1,
      addition: "",
      municipalityId: "0356",
      pickups: [{ date: "2027-01-04", fraction: "REST" }, { date: "2027-01-11", fraction: "GFT" }]
    },
    // A home BurgerPortaal lists without a single day (a flat with shared containers, most likely).
    { postCode: "0070ZZ", houseNumber: 2, addition: "", municipalityId: "0356", pickups: [] },
    {
      postCode: "0071ZZ",
      houseNumber: 1,
      addition: "",
      municipalityId: "0321",
      pickups: [
        { date: "2026-12-29", fraction: "GFT" },
        { date: "2027-01-05", fraction: "REST" },
        { date: "2027-01-07", fraction: "PAPIER" },
        { date: "2027-01-12", fraction: "GFT" }
      ]
    }
  ],
  [batOrganisation()]: [
    { postCode: "0181ZZ", houseNumber: 1, addition: "", municipalityId: "0824", pickups: [{ date: "2027-01-05", fraction: "REST-O" }] },
    { postCode: "0182ZZ", houseNumber: 1, addition: "", municipalityId: "0855", pickups: [{ date: "2027-01-04", fraction: "REST-GFTe" }] }
  ]
}

/**
 * The in-memory Afvalhulp, in Terneuzen: a home at `0018ZZ 1`, a unit 2-A
 * whose bare number Afvalhulp does not list, and a number 3 that Afvalhulp
 * accepts with any letter or addition but names bare (so 3A is not found).
 */
export const afvalhulpHomes: MijnAfvalhulpTesting.FakeAfvalhulp = [
  { postCode: "0018ZZ", houseNumber: 1, street: "Teststraat", town: "Testdorp", tenant: MijnAfvalhulpTesting.TENANT, days: MijnAfvalhulpTesting.defaultDays },
  { postCode: "0018ZZ", houseNumber: 2, suffix: "A", street: "Teststraat", town: "Testdorp", tenant: MijnAfvalhulpTesting.TENANT, days: { "2027-01-04": ["Papier"] } },
  { postCode: "0018ZZ", houseNumber: 3, street: "Teststraat", town: "Testdorp", tenant: MijnAfvalhulpTesting.TENANT, days: MijnAfvalhulpTesting.defaultDays, acceptsAnySuffix: true }
]

/**
 * The in-memory Kliko Groep portals: in Oude IJsselstreek a home at `0192ZZ 1` with days, `0192ZZ 2` known with no
 * day, and `0192ZZ 3` real but unknown to the portal; in Maassluis a home at `0193ZZ 1`. The register holds
 * Teststraat, Testdorp under each postcode, in its own municipality.
 */
const inMunicipality = (code: string) => Testing.testAddresses.map((a) => ({ ...a, municipality: Municipality.make(code, "x").code }))
export const klikogroepHomes: KlikoGroepTesting.FakeKlikoGroep = {
  calendars: {
    "454": { "0192ZZ:1": KlikoGroepTesting.defaultEntries, "0192ZZ:2": [] },
    "505": { "0193ZZ:1": KlikoGroepTesting.maassluisEntries }
  },
  register: { "0192ZZ": inMunicipality("1509"), "0193ZZ": inMunicipality("0556") }
}

/** A real Terneuzen home (in the register) that Afvalhulp does not list: `0018ZZ 4`. */
export const afvalhulpRegisterOnly: MijnAfvalhulpTesting.FakeAfvalhulp = [
  { postCode: "0018ZZ", houseNumber: 4, street: "Teststraat", town: "Testdorp", tenant: MijnAfvalhulpTesting.TENANT }
]

/**
 * The in-memory Borsele and Goes calendar sites: at Borsele a home at
 * `0040ZZ 1`, at Goes homes at `0041ZZ 1` and `0041ZZ 4A-2` (its page `4A2`), each with 2026
 * and 2027 published. At `0042ZZ` (Goes) the homes 1 and 4A-2 have empty calendars and pages without a list of
 * next collections (4A-2 is "check with your collector", 1 is "no kerbside pickups"). Every postcode holds
 * Teststraat, Testdorp in the national register, which the SDK checks every address against.
 */
const goesYears = { "2026": ICalendarTesting.goesYearOf(2026), "2027": ICalendarTesting.goesYearOf(2027) }
const emptyYears = { "2026": [], "2027": [] }
export const icalendarSite: ICalendarTesting.FakeSite = {
  homes: { "0040ZZ/1": ICalendarTesting.published(2026, 2027) },
  goes: { "0041ZZ/1": goesYears, "0041ZZ/4A2": goesYears, "0042ZZ/1": emptyYears, "0042ZZ/4A2": emptyYears },
  noDatesList: ["0042ZZ/1", "0042ZZ/4A2"],
  register: { "0040ZZ": Testing.testAddresses, "0041ZZ": Testing.testAddresses, "0042ZZ": Testing.testAddresses }
}

/**
 * The fake register: `0000ZZ` is in a municipality Twente Milieu (Ximmio)
 * serves, `0002ZZ` in one it leaves out, `0003ZZ` in one nobody serves,
 * `0004ZZ` in one HVC (Opzet) serves, `0005ZZ` in one Cure (MijnAfvalwijzer) serves,
 * `0006ZZ` in one ROVA serves, `0007ZZ` in Arnhem (PreZero, handed over to ROVA after 30 June 2027),
 * `0008ZZ` in Apeldoorn (Circulus), `0009ZZ` in Amsterdam (Amsterdam's open data),
 * `0010ZZ` in Heerlen (Rd4), `0011ZZ` in Maastricht (Gemeente Maastricht, on Rd4's platform),
 * `0012ZZ` in Helmond (Blink, on DeAfvalApp), `0013ZZ` in Land van Cuijk, `0014ZZ` in Maashorst,
 * `0015ZZ` in Gennep (Dar, on Opzet, from 1 January 2027; Remondis, outside Kliko, until then),
 * `0016ZZ` in Middelburg (the shared Middelburg and Vlissingen host until 31 December 2026, Middelburg's own from
 * 1 January 2027), `0017ZZ` in Best (Best's own host from 1 January 2027; MijnAfvalwijzer, not served, until then),
 * `0018ZZ` in Terneuzen (on Afvalhulp),
 * `0020ZZ` in Bergen (L) and `0021ZZ` in Oosterhout (both on Afvalinfolijn), `0022ZZ` in Landsmeer (left out),
 * `0030ZZ` in Vlaardingen and `0031ZZ` in Schiedam (Irado), `0032ZZ` in Voorne aan Zee (Reinis, no home there),
 * `0050ZZ` in Oudewater and `0051ZZ` in Woerden (Gemeente Woerden en Oudewater, on Ximmio; no home there by default),
 * `0060ZZ` in Voorne aan Zee and `0061ZZ` in Nissewaard (Reinis; Nissewaard left out),
 * `0180ZZ` in De Bilt (upcoming at ROVA from 1 January 2027, not routed; PreZero, outside Kliko, until then),
 * `0183ZZ` in Oost Gelre (left out at ROVA since 18 December 2026),
 * `0070ZZ` in Nieuwegein (RMN, on BurgerPortaal) and `0071ZZ` in Houten (RMN from 1 January 2027; PreZero, outside
 * Kliko, until then),
 * `0040ZZ` in Borsele (its own calendar files), `0041ZZ` and `0042ZZ` in Goes (its own calendar files),
 * `0190ZZ` in Montferland (its afvalwijzer, left out: 2027's paper is listed only through February),
 * `0191ZZ` in Drimmelen (Straatbeeld),
 * `0192ZZ` in Oude IJsselstreek and `0193ZZ` in Maassluis (Kliko Groep, both served as unlisted).
 */
/** Straatbeeld's fake: `0191ZZ 1` in Drimmelen with the default Drimmelen-style calendar. */
const straatbeeldHomes: StraatbeeldTesting.FakeStraatbeeld = {
  schedules: { "0191ZZ": StraatbeeldTesting.defaultEntries },
  register: {
    "0191ZZ": [{ houseNumber: "1", houseLetter: "", addition: "", street: "Teststraat", city: "Testdorp", municipality: Municipality.MunicipalityCode.make("1719") }]
  }
}

export const register = {
  "0000ZZ": [twenteMilieu.served[0]],
  "0004ZZ": [hvcMunicipality],
  "0005ZZ": [cure.served[0]!],
  "0006ZZ": [zwolle],
  "0007ZZ": [arnhem],
  "0008ZZ": [apeldoorn],
  "0009ZZ": [Municipality.make("0363", "Amsterdam")],
  "0010ZZ": [Municipality.make("0917", "Heerlen")],
  "0011ZZ": [Municipality.make("0935", "Maastricht")],
  "0012ZZ": [Municipality.make("0794", "Helmond")],
  "0013ZZ": [Municipality.make("1982", "Land van Cuijk")],
  "0014ZZ": [Municipality.make("1991", "Maashorst")],
  "0015ZZ": [Municipality.make("0907", "Gennep")],
  "0016ZZ": [Municipality.make("0687", "Middelburg")],
  "0017ZZ": [Municipality.make("0753", "Best")],
  "0018ZZ": [Municipality.make("0715", "Terneuzen")],
  "0020ZZ": [Municipality.make("0893", "Bergen (L)")],
  "0021ZZ": [Municipality.make("0826", "Oosterhout")],
  "0022ZZ": [Municipality.make("0415", "Landsmeer")],
  "0030ZZ": [Municipality.make("0622", "Vlaardingen")],
  "0031ZZ": [Municipality.make("0606", "Schiedam")],
  "0032ZZ": [Municipality.make("1992", "Voorne aan Zee")],
  "0050ZZ": [Municipality.make("0589", "Oudewater")],
  "0051ZZ": [Municipality.make("0632", "Woerden")],
  "0060ZZ": [Municipality.make("1992", "Voorne aan Zee")],
  "0061ZZ": [Municipality.make("1930", "Nissewaard")],
  "0180ZZ": [Municipality.make("0310", "De Bilt")],
  "0183ZZ": [Municipality.make("1586", "Oost Gelre")],
  "0070ZZ": [Municipality.make("0356", "Nieuwegein")],
  "0071ZZ": [Municipality.make("0321", "Houten")],
  "0040ZZ": [Municipality.make("0654", "Borsele")],
  "0041ZZ": [Municipality.make("0664", "Goes")],
  "0042ZZ": [Municipality.make("0664", "Goes")],
  "0181ZZ": [Municipality.make("0824", "Oisterwijk")],
  "0182ZZ": [Municipality.make("0855", "Tilburg")],
  "0190ZZ": [Municipality.make("1955", "Montferland")],
  "0191ZZ": [Municipality.make("1719", "Drimmelen")],
  "0192ZZ": [Municipality.make("1509", "Oude IJsselstreek")],
  "0193ZZ": [Municipality.make("0556", "Maassluis")],
  "0002ZZ": [Municipality.make("0158", "Haaksbergen")],
  "0003ZZ": [Municipality.make("9996", "Nergenshuizen")]
}

/**
 * The production wiring from worker.ts (Calendar over every collector of every
 * platform, less any switched off, behind the sealed cache) with the in-memory
 * Ximmio, Opzet, MijnAfvalwijzer, ROVA, Circulus, Amsterdam, Rd4, DeAfvalApp, Afvalinfolijn, Irado, Reinis, BurgerPortaal, Omrin, Afvalhulp, Borsele's site, Montferland's afvalwijzer, Straatbeeld and Kliko Groep,
 * register and KV. `ximmio`, `opzet`, `deafvalapp` and `afvalinfolijn` replace that SDK's in-memory one (to count
 * its requests, say), `store` the KV (to share one cache between servers), `locator` the register (to add postcodes) and
 * `defer` how cache writes run (inline by default; the Worker's `waitUntil`), and `detach` how a load concurrent
 * requests share runs (a forked fiber by default; the Worker's `waitUntil` too).
 */
export const calendarWith = (options: {
  readonly disabled?: ReadonlyArray<Provider>
  readonly ximmio?: Layer.Layer<Ximmio>
  readonly opzet?: Layer.Layer<Opzet>
  readonly deafvalapp?: Layer.Layer<DeAfvalApp>
  readonly afvalinfolijn?: Layer.Layer<Afvalinfolijn>
  readonly rd4?: Layer.Layer<Rd4>
  readonly reinis?: Layer.Layer<Reinis>
  readonly amsterdam?: Layer.Layer<Amsterdam>
  readonly burgerportaal?: Layer.Layer<Burgerportaal>
  readonly store?: Layer.Layer<KeyValueStore.KeyValueStore>
  readonly locator?: Layer.Layer<Locator.Locator>
  readonly defer?: (write: Effect.Effect<void>) => Effect.Effect<void>
  readonly detach?: (load: Effect.Effect<void>) => Effect.Effect<void>
} = {}) =>
  Calendar.layer(Collectors.enabled(options.disabled ?? [])).pipe(
    Layer.provide(
      Layer.mergeAll(
        options.ximmio ?? Ximmio.layerTest(),
        options.opzet ?? Opzet.layerTest(opzetData, prezeroData, darData, middelburgVlissingenData, middelburgData, bestData),
        MijnAfvalwijzer.layerTest(mijnAfvalwijzerSite),
        Rova.layerTest(rovaData),
        Circulus.layerTest(circulusHomes),
        options.amsterdam ?? Amsterdam.layerTest(amsterdamTable),
        options.rd4 ?? Rd4.layerTest(rd4Homes),
        options.deafvalapp ?? DeAfvalApp.layerTest(deafvalappHomes),
        options.afvalinfolijn ?? Afvalinfolijn.layerTest(afvalinfolijnHomes),
        Irado.layerTest(iradoHomes),
        options.reinis ?? Reinis.layerTest(reinisHomes),
        options.burgerportaal ?? Burgerportaal.layerTest(burgerportaalHomes),
        Omrin.layerTest(),
        MijnAfvalhulp.layerTest(afvalhulpHomes, afvalhulpRegisterOnly),
        ICalendar.layerTest(icalendarSite),
        Montferland.layerTest(),
        Straatbeeld.layerTest(straatbeeldHomes),
        KlikoGroep.layerTest(klikogroepHomes)
      )
    ),
    Layer.provide(options.locator ?? Testing.layerLocator(register)),
    Layer.provide(ResponseCache.layer({
      secret: settings().cacheSecret,
      ...(options.defer === undefined ? {} : { defer: options.defer }),
      ...(options.detach === undefined ? {} : { inFlight: { detach: options.detach } })
    })),
    Layer.provide(options.store ?? KeyValueStore.layerMemory)
  )

export const calendarTest = calendarWith()

/** Builds the served handler over the fake upstream and returns a raw `fetch`. */
export const serve = (options: {
  readonly settings?: Settings.Shape
  readonly limiter?: Layer.Layer<GuestLimiter>
  readonly calendar?: Layer.Layer<Calendar.Calendar>
} = {}) =>
  Effect.gen(function*() {
    const handler = yield* makeHttpEffect.pipe(
      Effect.provide(Layer.mergeAll(
        options.calendar ?? calendarTest,
        Settings.layerWith(options.settings ?? settings()),
        options.limiter ?? GuestLimiter.unlimited
      ))
    )
    // Serve it the way the Worker host does (`HttpEffect.toHandled`), so pre-response
    // handlers such as the MCP session header apply.
    const web = HttpEffect.toWebHandler(handler)
    const context = yield* Effect.context<never>()
    const fetch = (request: Request) => Effect.promise(() => web(request, context))
    return fetch
  })

/** An HttpClient whose requests go straight to `fetch`. */
export const inProcessClient = (fetch: (request: Request) => Effect.Effect<Response, unknown>) =>
  HttpClient.make((request, url) =>
    Effect.gen(function*() {
      const body = request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : undefined
      const web = new Request(url, { method: request.method, headers: request.headers, ...(body === undefined ? {} : { body }) })
      const response = yield* Effect.orDie(fetch(web))
      return HttpClientResponse.fromWeb(request, response)
    })
  )

/** An MCP client connected in-process, as the owner (with token) or a guest. */
export const connect = (
  fetch: (request: Request) => Effect.Effect<Response, unknown>,
  as: { readonly token?: string; readonly ip?: string; readonly protocol?: McpProtocol.ProtocolAdapter<McpClient.ProtocolVersion> } = {}
) =>
  Layer.build(
    McpClient.layerHttp({
      name: "kliko-tests",
      version: "0.0.0",
      url: "http://kliko.test/mcp",
      protocol: as.protocol ?? McpProtocol.v2026_07_28,
      headers: {
        ...(as.token === undefined ? {} : { authorization: `Bearer ${as.token}` }),
        ...(as.ip === undefined ? {} : { "cf-connecting-ip": as.ip })
      }
    }).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, inProcessClient(fetch))))
  ).pipe(Effect.map((context) => Context.get(context, McpClient.McpClient)))
