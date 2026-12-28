/**
 * The live tests' oracle (`oracle.ts`), run offline against a scripted
 * portal that answers `/xas/` and `/pages/` the way 21south's Mendix portal
 * does: a session, the address form, a unit list, groups (or none),
 * templates, and a calendar. No live traffic; the only address is 0000ZZ.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import { CALENDAR_NAME, Pace, type PortalCalendar, portalDays } from "./oracle.ts"

interface Unit {
  readonly letter: string
  readonly addition: string
}

interface Portal {
  /** Page paths are cached per run by path: each scenario has its own. */
  readonly name: string
  /** The number's units; empty: a single address, which opens its groups (or templates) at once. */
  readonly units: ReadonlyArray<Unit>
  /** RMN's: a letter or an addition in the form opens no page. */
  readonly refusesUnit?: boolean
  /** Answers a search with a validation message: a unit's search only, the bare number's only, or every search. */
  readonly validates?: "unit" | "bare" | "all"
  /** A plain number's search opens no page. */
  readonly opensNothing?: boolean
  /** The unit chosen from the list opens no page. */
  readonly unitOpensNothing?: boolean
  /** The groups and the templates each leads to; `undefined`: no group step. */
  readonly groups?: Readonly<Record<string, ReadonlyArray<string>>>
  /** The templates, when there is no group step. */
  readonly templates?: ReadonlyArray<string>
  /** Each template after the first lists a different day (two "Afvalkalender" templates that disagree). */
  readonly disagrees?: boolean
  /** Breda's: the calendar's group opens its calendar at once (with two "Afvalkalender" templates shown). */
  readonly groupOpensCalendar?: boolean
  /** Leiden's, for some addresses: no group and no template step, the address opens the calendar at once, with these templates shown. */
  readonly opensCalendar?: ReadonlyArray<string>
  /** An earlier step (the groups page) also carries a result set, for another calendar with other days. */
  readonly staleResultSet?: boolean
  /** Albrandswaard's page after a unit choice: this group is listed twice, under one name, each its own object. */
  readonly listedTwice?: string
  /** The second listing's calendar lists other days. */
  readonly twiceDisagrees?: boolean
}

/** The days per unit (`letter|addition`, `|` for the bare number), each labelled with its unit so a wrong one shows. */
const daysOf = (unit: string) => [
  { day: Date.UTC(2027, 0, 4, 6), key: "4-1-2027", label: `Restafval ${unit}` },
  { day: Date.UTC(2026, 11, 1, 6), key: "1-12-2026", label: `Papier ${unit}` }
]

const op = (name: string, parameter: string) => `"operationId":"${name}","parameters":[{"name":"${parameter}"`
const object = (guid: string, type: string, attributes: Record<string, unknown>) => ({
  guid,
  objectType: `Burger_Applicatie.${type}`,
  attributes: Object.fromEntries(Object.entries(attributes).map(([k, v]) => [k, { value: v }]))
})

const bodyOf = (request: HttpClientRequest.HttpClientRequest): Record<string, any> =>
  request.body._tag === "Uint8Array" ? JSON.parse(new TextDecoder().decode(request.body.body)) : {}

/** The scripted portal as an `HttpClient`. */
const fakePortal = (portal: Portal) => {
  const path = (page: string) => `Fake/${portal.name}_${page}.page.xml`
  const pages: Record<string, string> = {
    [path("Landing")]: `"path":"Burger_Applicatie.link","operationId":"op-link" "argMap":{"link":{"a":1},"helper":{"a":1}},"config":{"operationId":"op-submit"`,
    [path("MeerdereAdressen")]: `"argMap":{"Adres":{"a":1}},"config":{"operationId":"op-unit"`,
    [path("Groups")]: op("op-group", "Group"),
    [path("Templates")]: op("op-template", "Template"),
    [path("Calendar")]: op("op-calendar", "aid")
  }
  let chosen = "|"
  let shown: ReadonlyArray<string> = []
  let template = ""
  let templateIndex = 0
  let groupIndex = 0
  const open = (page: string) => ({ instructions: [{ type: "open_form", args: { FormPath: path(page) } }] })
  const templates = (names: ReadonlyArray<string>) => {
    shown = names
    return templatesPage(names)
  }
  const templatesPage = (names: ReadonlyArray<string>) => ({
    ...open("Templates"),
    objects: names.map((n, i) => object(`t${i}`, "Template", { Naam: n }))
  })
  const located = () =>
    portal.opensCalendar !== undefined
      ? {
        ...open("Calendar"),
        objects: [
          object("r0", "ResultSet_Templates", { aid: "fake-aid" }),
          object("r1", "ResultSet_Templates", { aid: "fake-aid-1" }),
          ...portal.opensCalendar.map((n, i) => object(`t${i}`, "Template", { Naam: n }))
        ]
      }
      : portal.groups === undefined
      ? templates(portal.templates ?? [])
      : {
        ...open("Groups"),
        objects: [
          ...Object.keys(portal.groups).map((n, i) => object(`g${i}`, "Group", { Omschrijving: n })),
          ...(portal.listedTwice === undefined ? [] : [object(`g${Object.keys(portal.groups).length}`, "Group", { Omschrijving: portal.listedTwice })]),
          ...(portal.staleResultSet === true ? [object("rs", "ResultSet_Templates", { aid: "fake-aid-stale" })] : [])
        ]
      }
  const answer = (body: Record<string, any>): unknown => {
    if (body["action"] === "get_session_data") return { csrftoken: "fake", ...open("Landing") }
    const id = body["operationId"]
    if (id === "op-link") return { objects: [object("h", "helper", {}), object("l", "link", {})] }
    if (id === "op-submit") {
      const form = body["changes"]?.["h"] ?? {}
      const postCode = form["adres"]?.value ?? ""
      if (postCode !== "0000ZZ") return { datavalidation: [{ message: "unknown" }] }
      const letter = form["huisnummerletter"]?.value ?? ""
      const addition = form["housenummeraddition"]?.value ?? ""
      const hasUnit = letter !== "" || addition !== ""
      if (portal.validates === "all" || (portal.validates === "unit" && hasUnit) || (portal.validates === "bare" && !hasUnit)) return { datavalidation: [{ message: "refused" }] }
      if (portal.refusesUnit === true && hasUnit) return {}
      if (portal.units.length > 0) {
        return { ...open("MeerdereAdressen"), objects: portal.units.map((u, i) => object(`u${i}`, "Adres", { Letter: u.letter, Toevoeging: u.addition })) }
      }
      chosen = "|"
      return portal.opensNothing === true ? {} : located()
    }
    if (id === "op-unit") {
      const index = Number(String(body["params"]?.["Adres"]?.guid ?? "").slice(1))
      const unit = portal.units[index]
      chosen = unit === undefined ? "?" : `${unit.letter}|${unit.addition}`
      return portal.unitOpensNothing === true ? {} : located()
    }
    if (id === "op-group") {
      const index = Number(String(body["params"]?.["Group"]?.guid ?? "").slice(1))
      if (portal.groupOpensCalendar === true) {
        return {
          ...open("Calendar"),
          objects: [
            object("r0", "ResultSet_Templates", { aid: "fake-aid" }),
            object("r1", "ResultSet_Templates", { aid: "fake-aid-1" }),
            object("t0", "Template", { Naam: "Afvalkalender" }),
            object("t1", "Template", { Naam: "Afvalkalender" })
          ]
        }
      }
      groupIndex = index
      const names = Object.keys(portal.groups ?? {})
      const name = index < names.length ? names[index] : portal.listedTwice
      return templates(portal.groups?.[name ?? ""] ?? [])
    }
    if (id === "op-template") {
      templateIndex = Number(String(body["params"]?.["Template"]?.guid ?? "").slice(1))
      template = shown[templateIndex] ?? "?"
      if (!CALENDAR_NAME.test(template) && template !== "Ophaalschema") return {}
    }
    if (id === "op-template") return { ...open("Calendar"), objects: [object("r", "ResultSet_Templates", { aid: "fake-aid" })] }
    if (id === "op-calendar") {
      if (body["params"]?.["aid"]?.value === "fake-aid-1") templateIndex = 1
      if (body["params"]?.["aid"]?.value === "fake-aid-stale") {
        return { objects: [object("ps-0", "FractieSet_Planning", { Van: Date.UTC(2027, 0, 9, 6), MatchKey: "9-1-2027", FractieOmschrijving: "Stale" })] }
      }
      return {
        objects: daysOf(chosen).map((d, i) =>
          object(`p${templateIndex}-${i}`, "FractieSet_Planning", {
            Van: d.day,
            MatchKey: d.key,
            FractieOmschrijving: portal.disagrees === true && templateIndex > 0
              ? `${d.label} (another template)`
              : portal.twiceDisagrees === true && groupIndex >= Object.keys(portal.groups ?? {}).length
              ? `${d.label} (another group)`
              : d.label
          })
        )
      }
    }
    return {}
  }
  return HttpClient.make((request, url) =>
    Effect.sync(() => {
      const json = (status: number, value: unknown) =>
        HttpClientResponse.fromWeb(request, new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } }))
      if (url.pathname === "/xas/" && request.method === "POST") return json(200, answer(bodyOf(request)))
      const page = pages[url.pathname.replace("/pages/nl_NL/", "")]
      return page === undefined
        ? HttpClientResponse.fromWeb(request, new Response("Not Found", { status: 404 }))
        : HttpClientResponse.fromWeb(request, new Response(page, { status: 200 }))
    })
  )
}

const ask = (portal: Portal, unit: Unit = { letter: "", addition: "" }, slug = "fake") =>
  portalDays(slug, { postCode: "0000ZZ", houseNumber: 1, houseLetter: unit.letter, addition: unit.addition }, "2026-12-15").pipe(
    Effect.provide(Layer.succeed(HttpClient.HttpClient, fakePortal(portal))),
    Effect.provideService(Pace, "0 millis")
  )

const outcome = (portal: Portal, unit?: Unit, slug?: string) =>
  ask(portal, unit, slug).pipe(
    Effect.map((c: PortalCalendar) => (c.known ? c.days.map((d) => `${d.date} ${d.label}`).join(", ") : "unknown")),
    Effect.catchTag("OracleError", (e) => Effect.succeed(`OracleError: ${e.what}`))
  )

const GROUPS = { "Minicontainer": ["Aanvragen"], "Informatie Afvalkalender": ["Afvalwijzer", "Afvalkalender"] }
const utrechtLike: Portal = { name: "groups", units: [], groups: GROUPS }

describe("portal oracle", () => {
  it.effect("reads a portal with groups: the calendar's days from today, each on its Amsterdam day", () =>
    Effect.gen(function*() {
      assert.strictEqual(yield* outcome(utrechtLike), "2027-01-04 Restafval |")
    }))

  it.effect("finds the calendar's group in any case, and Tilburg's 'Kalender/ Afvalgids'", () =>
    Effect.gen(function*() {
      const groningen = { name: "lower", units: [], groups: { "Minicontainer": ["X"], "Containerlocaties, afvalkalender, afvalwijzer": ["afvalkalender"] } }
      assert.strictEqual(yield* outcome(groningen), "2027-01-04 Restafval |")
      const tilburg = { name: "tilburg", units: [], groups: { "Kalender/ Afvalgids\nKaart containers": ["Afvalkalender", "Kaart containers", "Afvalgids"] } }
      assert.strictEqual(yield* outcome(tilburg), "2027-01-04 Restafval |")
      assert.isFalse(CALENDAR_NAME.test("Kalenders en meer"))
    }))

  it.effect("reads Leiden's 'Ophaalschema', as templates or through its group, on Leiden's portal only and only where nothing is named as a calendar", () =>
    Effect.gen(function*() {
      const leiden = (portal: Portal) => outcome(portal, undefined, "leiden")
      const direct = { name: "leidendirect", units: [], templates: ["Ophaalschema", "Ophaalschema"] }
      assert.strictEqual(yield* leiden(direct), "2027-01-04 Restafval |")
      const grouped = { name: "leidengroup", units: [], groups: { "Containerpas": ["Aanvragen"], "Ophaalschema": ["Ophaalschema", "Ophaalschema"] } }
      assert.strictEqual(yield* leiden(grouped), "2027-01-04 Restafval |")
      // Its groups as the portal names them: only the one about collection days leads to the calendar.
      const real = {
        name: "leidenreal",
        units: [],
        groups: {
          "Een nieuwe containerpas aanvragen.": ["Aanvragen"],
          "Een afspraak maken voor het laten ophalen van grofvuil, matras of snoeiafval.": ["Aanvragen"],
          "Een minicontainer aanvragen, inleveren of laten repareren.": ["Aanvragen"],
          "Wanneer we het afval in uw straat ophalen (incl. vervangende ophaaldagen).": ["Ophaalschema", "Ophaalschema"]
        }
      }
      assert.strictEqual(yield* leiden(real), "2027-01-04 Restafval |")
      assert.include(yield* outcome(real), "no single calendar group (0 of 4 groups")
      // Any other portal without a calendar by name stays a loud failure.
      assert.strictEqual(yield* outcome(direct), "OracleError: portal changed: no Afvalkalender (0 of templates Ophaalschema / Ophaalschema)")
      assert.include(yield* outcome(grouped), "no single calendar group (0 of 2 groups Containerpas / Ophaalschema")
      // A group's name with a digit in it is never written.
      assert.include(yield* outcome({ name: "digit", units: [], groups: { "Teststraat 1": ["X"], "Containerpas": ["X"] } }), "(0 of 2 groups (a name with a number) / Containerpas,")
      // Its two templates are both read: days that differ are a loud failure, never one picked.
      assert.strictEqual(
        yield* leiden({ ...direct, name: "leidendiffer", disagrees: true }),
        "OracleError: portal changed: 2 calendar templates of one name list different days"
      )
      // A calendar by name still wins, for groups and templates alike: the schedule's group leads nowhere here.
      const both = { name: "leidenboth", units: [], groups: { "Ophaalschema": ["Aanvragen"], "Afvalkalender": ["Ophaalschema", "Afvalkalender"] } }
      assert.strictEqual(yield* leiden(both), "2027-01-04 Restafval |")
      // Two groups that both name a schedule, under different names, are a guess: refused.
      const two = { name: "leidentwo", units: [], groups: { "Ophaalschema afval": ["Ophaalschema"], "Ophaalschema grofvuil": ["Ophaalschema"] } }
      assert.include(yield* leiden(two), "no single calendar group (2 of 2 groups Ophaalschema afval / Ophaalschema grofvuil")
    }))

  it.effect("with no group step, reads the templates from the address's own page", () =>
    Effect.gen(function*() {
      assert.strictEqual(yield* outcome({ name: "nogroup", units: [], templates: ["Afvalkalender", "Afvalgids"] }), "2027-01-04 Restafval |")
    }))

  it.effect("a portal without an Afvalkalender template, or a wrong group, fails loudly", () =>
    Effect.gen(function*() {
      assert.strictEqual(
        yield* outcome({ name: "notemplate", units: [], templates: ["Afvalgids"] }),
        "OracleError: portal changed: no Afvalkalender (0 of templates Afvalgids)"
      )
      // Only the calendar's group leads to its template: any other group is a loud failure, never another page's days.
      const wrong = { name: "wronggroup", units: [], groups: { "Minicontainer": ["Aanvragen"], "Gft op afroep": ["Afvalgids"] } }
      assert.strictEqual(
        yield* outcome(wrong),
        "OracleError: portal changed: no single calendar group (0 of 2 groups Minicontainer / Gft op afroep, 0 in the opening answer; the address's page)"
      )
    }))

  it.effect("one calendar group listed twice under one name (Albrandswaard after a unit choice): both read, the same days", () =>
    Effect.gen(function*() {
      const albrandswaard = {
        name: "twice",
        units: [{ letter: "A", addition: "" }, { letter: "B", addition: "" }],
        groups: { "Minicontainer": ["Aanvragen"], "- Containerlocaties\n- Afvalwijzer\n- Afvalkalender": ["Afvalwijzer", "Afvalkalender"] },
        listedTwice: "- Containerlocaties\n- Afvalwijzer\n- Afvalkalender"
      }
      assert.strictEqual(yield* outcome(albrandswaard, { letter: "B", addition: "" }), "2027-01-04 Restafval B|")
      // Listed twice, with different days: a loud failure, never one of them picked.
      assert.strictEqual(
        yield* outcome({ ...albrandswaard, name: "twicedisagree", twiceDisagrees: true }, { letter: "B", addition: "" }),
        "OracleError: portal changed: 2 calendar groups of one name list different days"
      )
    }))

  it.effect("two calendar groups, or two calendar templates, fail loudly, never one picked", () =>
    Effect.gen(function*() {
      const groups = { name: "twogroups", units: [], groups: { "Afvalkalender": ["Afvalkalender"], "Kalender/ Afvalgids": ["Afvalkalender"] } }
      assert.strictEqual(
        yield* outcome(groups),
        "OracleError: portal changed: no single calendar group (2 of 2 groups Afvalkalender / Kalender/ Afvalgids, 2 in the opening answer; the address's page)"
      )
      const templates = { name: "twotemplates", units: [], templates: ["Kalender 2026", "Kalender 2027"] }
      assert.strictEqual(yield* outcome(templates), "OracleError: portal changed: no Afvalkalender (2 of templates Kalender 2026 / Kalender 2027)")
    }))

  it.effect("two templates of one calendar name (Breda's, Moerdijk's): both are read, and their days must agree", () =>
    Effect.gen(function*() {
      const agree = { name: "twoexact", units: [], templates: ["Afvalkalender", "Afvalkalender"] }
      assert.strictEqual(yield* outcome(agree), "2027-01-04 Restafval |")
      const moerdijk = { name: "twosamename", units: [], templates: ["Gemeente Moerdijk Afvalkalender", "Gemeente Moerdijk Afvalkalender"] }
      assert.strictEqual(yield* outcome(moerdijk), "2027-01-04 Restafval |")
      const differ = { name: "twoexactdiffer", units: [], templates: ["Afvalkalender", "Afvalkalender"], disagrees: true }
      assert.strictEqual(yield* outcome(differ), "OracleError: portal changed: 2 calendar templates of one name list different days")
    }))

  it.effect("a group that opens its calendar at once (Breda's) is read from that page, with no template step", () =>
    Effect.gen(function*() {
      const breda = { name: "groupcalendar", units: [], groups: { "Afvalkalender": [] }, groupOpensCalendar: true }
      assert.strictEqual(yield* outcome(breda), "2027-01-04 Restafval |")
      const differ = { ...breda, name: "groupcalendardiffer", disagrees: true }
      assert.strictEqual(yield* outcome(differ), "OracleError: portal changed: 2 result sets list different days")
      // A result set an earlier step left behind is not this answer's: never read, so it can neither agree nor differ.
      const stale = { ...breda, name: "groupcalendarstale", staleResultSet: true }
      assert.strictEqual(yield* outcome(stale), "2027-01-04 Restafval |")
    }))

  it.effect("an address that opens its calendar at once (Leiden's) is read from that page, only where every template is the calendar's by name", () =>
    Effect.gen(function*() {
      const leiden = (portal: Portal) => outcome(portal, undefined, "leiden")
      const atOnce = { name: "leidenatonce", units: [], opensCalendar: ["Ophaalschema", "Ophaalschema"] }
      assert.strictEqual(yield* leiden(atOnce), "2027-01-04 Restafval |")
      assert.strictEqual(
        yield* leiden({ ...atOnce, name: "leidenatoncediffer", disagrees: true }),
        "OracleError: portal changed: 2 result sets list different days"
      )
      // Another template beside it, none at all, or another portal: never read as the calendar.
      assert.include(yield* leiden({ ...atOnce, name: "leidenmixed", opensCalendar: ["Ophaalschema", "Afvalgids"] }), "OracleError: portal changed:")
      assert.include(yield* leiden({ ...atOnce, name: "leidennone", opensCalendar: [] }), "OracleError: portal changed:")
      assert.include(yield* outcome(atOnce), "OracleError: portal changed: no Afvalkalender (0 of templates")
      const elsewhere = { ...atOnce, name: "elsewhereatonce", opensCalendar: ["Afvalkalender", "Afvalkalender"] }
      assert.include(yield* outcome(elsewhere), "OracleError: portal changed: no template operation")
    }))

  it.effect("an exact Afvalkalender template wins over another calendar-like name", () =>
    Effect.gen(function*() {
      const portal = { name: "exactwins", units: [], templates: ["Kalender containers", "Afvalkalender"] }
      assert.strictEqual(yield* outcome(portal), "2027-01-04 Restafval |")
    }))

  it.effect("takes a unit only from the portal's list, by letter and addition exactly", () =>
    Effect.gen(function*() {
      const portal = { name: "units", units: [{ letter: "A", addition: "" }, { letter: "A", addition: "1" }], groups: GROUPS }
      assert.strictEqual(yield* outcome(portal, { letter: "A", addition: "1" }), "2027-01-04 Restafval A|1")
      assert.strictEqual(yield* outcome(portal, { letter: "A", addition: "" }), "2027-01-04 Restafval A|")
      assert.strictEqual(yield* outcome(portal, { letter: "B", addition: "" }), "unknown")
    }))

  it.effect("two listed units that can't be told apart are unknown, never the first", () =>
    Effect.gen(function*() {
      const portal = { name: "twins", units: [{ letter: "A", addition: "" }, { letter: "a", addition: " " }], groups: GROUPS }
      assert.strictEqual(yield* outcome(portal, { letter: "A", addition: "" }), "unknown")
    }))

  it.effect("a portal that refuses a unit in its form is asked for the bare number, and the unit taken from its list", () =>
    Effect.gen(function*() {
      const portal = { name: "refuses", units: [{ letter: "", addition: "2" }, { letter: "", addition: "3" }], refusesUnit: true, groups: GROUPS }
      assert.strictEqual(yield* outcome(portal, { letter: "", addition: "3" }), "2027-01-04 Restafval |3")
    }))

  it.effect("says when a unit came from the bare number's list, and only then", () =>
    Effect.gen(function*() {
      const refuses = { name: "refuses", units: [{ letter: "", addition: "2" }, { letter: "", addition: "3" }], refusesUnit: true, groups: GROUPS }
      const lists = { name: "units", units: [{ letter: "A", addition: "" }, { letter: "A", addition: "1" }], groups: GROUPS }
      assert.isTrue((yield* ask(refuses, { letter: "", addition: "3" })).viaUnitList, "a refused unit, taken from the list")
      assert.isFalse((yield* ask(lists, { letter: "A", addition: "1" })).viaUnitList, "a unit its own search found")
      assert.isFalse((yield* ask(utrechtLike)).viaUnitList, "a plain number")
    }))

  it.effect("a refused unit whose bare number lists no units is unknown, never the bare number's days", () =>
    Effect.gen(function*() {
      const portal = { name: "refusesbare", units: [], refusesUnit: true, groups: GROUPS }
      assert.strictEqual(yield* outcome(portal, { letter: "A", addition: "" }), "unknown")
    }))

  describe("says which path gave up, in fixed words", () => {
    const because = (portal: Portal, unit?: Unit) => Effect.map(ask(portal, unit), (c) => c.known ? "known" : c.unknownBecause ?? "no reason")
    const refused = (name: string, units: ReadonlyArray<Unit>, extra: Partial<Portal> = {}): Portal => ({ name, units, refusesUnit: true, groups: GROUPS, ...extra })

    it.effect("a validation message, on the unit's own search or on the bare number", () =>
      Effect.gen(function*() {
        const unit = { name: "validatesunit", units: [{ letter: "A", addition: "" }], validates: "unit", groups: GROUPS } satisfies Portal
        assert.strictEqual(yield* because(unit, { letter: "A", addition: "" }), "validation on the unit's search")
        assert.strictEqual(yield* because({ name: "validatesall", units: [], validates: "all", groups: GROUPS }), "validation on the bare number")
        // A unit refused in the form, then its bare number refused with a message.
        const refusedThenValid = refused("refusesvalidates", [], { validates: "bare" })
        assert.strictEqual(yield* because(refusedThenValid, { letter: "A", addition: "" }), "validation on the bare number")
      }))

    it.effect("a refused unit whose bare number lists none", () =>
      Effect.gen(function*() {
        assert.strictEqual(yield* because(refused("refusesbare", []), { letter: "A", addition: "" }), "no unit list")
      }))

    it.effect("no listed unit, and whether one matches once letter and addition are joined", () =>
      Effect.gen(function*() {
        const listed = refused("refuses", [{ letter: "", addition: "2" }, { letter: "", addition: "3" }])
        assert.strictEqual(yield* because(listed, { letter: "", addition: "4" }), "no listed unit matches")
        // The portal writes the letter as an addition, or with a hyphen: the same unit, written differently.
        const asAddition = refused("letterasaddition", [{ letter: "", addition: "A" }, { letter: "", addition: "B" }])
        assert.strictEqual(yield* because(asAddition, { letter: "A", addition: "" }), "no listed unit matches (one does with letter and addition joined)")
        const hyphen = refused("hyphen", [{ letter: "", addition: "-2" }, { letter: "", addition: "3" }])
        assert.strictEqual(yield* because(hyphen, { letter: "", addition: "2" }), "no listed unit matches (one does with letter and addition joined)")
        // Joined, two match: not one unit written differently.
        const two = refused("twojoined", [{ letter: "", addition: "A2" }, { letter: "A", addition: "-2" }])
        assert.strictEqual(yield* because(two, { letter: "A", addition: "2" }), "no listed unit matches")
      }))

    it.effect("several listed units that match", () =>
      Effect.gen(function*() {
        const twins = { name: "twins", units: [{ letter: "A", addition: "" }, { letter: "a", addition: " " }], groups: GROUPS }
        assert.strictEqual(yield* because(twins, { letter: "A", addition: "" }), "several listed units match")
      }))

    it.effect("with no unit list, the bare number's own days, or none when it opens no calendar", () =>
      Effect.gen(function*() {
        const bare = yield* ask(refused("refusesbare", []), { letter: "A", addition: "" })
        assert.strictEqual(bare.unknownBecause, "no unit list")
        assert.deepStrictEqual(bare.days, [], "never the bare number's days as the unit's")
        assert.deepStrictEqual(bare.bareNumberDays?.map((d) => `${d.date} ${d.label}`), ["2027-01-04 Restafval |"])
        const nothing = yield* ask(refused("refusesnothing", [], { opensNothing: true }), { letter: "A", addition: "" })
        assert.strictEqual(nothing.unknownBecause, "no unit list")
        assert.isUndefined(nothing.bareNumberDays)
        assert.isUndefined((yield* ask(refused("refuses", [{ letter: "", addition: "2" }]), { letter: "", addition: "9" })).bareNumberDays, "only with no unit list")
      }))

    it.effect("no page for a plain number, or after the unit choice", () =>
      Effect.gen(function*() {
        assert.strictEqual(yield* because({ name: "nothing", units: [], opensNothing: true, groups: GROUPS }), "no page")
        const unitNothing = refused("unitnothing", [{ letter: "", addition: "2" }], { unitOpensNothing: true })
        assert.strictEqual(yield* because(unitNothing, { letter: "", addition: "2" }), "no page after the unit choice")
      }))

    it.effect("a known address has no reason", () =>
      Effect.gen(function*() {
        assert.isUndefined((yield* ask(utrechtLike)).unknownBecause)
      }))
  })
})
