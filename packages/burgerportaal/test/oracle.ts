/**
 * The live tests' independent oracle: what 21south's own public portal
 * (`21burgerportaal.mendixcloud.com/p/<slug>/landing/`) shows for an address.
 * Test-only: never imported by `src`.
 *
 * The portal is a Mendix app with anonymous sessions. This module walks it the
 * way its pages do: the organisation's landing page, the address form, the
 * unit list when a number has several, the calendar's group (when the portal
 * has groups) and its "Afvalkalender" template, and the calendar itself. It uses its own client, with one session
 * per address and its own cookie jar, never shared, stored or logged, and no
 * redirects followed. The operations it calls are read from the portal's own
 * page definitions (cached once per run), so a redeploy that renames them
 * fails as "portal changed", never as a days mismatch. Each collection's day
 * is the portal's own `MatchKey`, checked against the Amsterdam day of its
 * timestamp. Stream names are returned as the portal writes them: each live
 * test maps them with its own table.
 *
 * It shares no code with the SDK, and its days come from 21south's Mendix
 * backend, not from the data API the SDK reads. What it cannot prove: both
 * are 21south's data, so a day 21south has wrong in both places, or a change a
 * municipality announced that 21south has not applied, passes.
 *
 * Errors carry fixed wording only: never an address, id, cookie, token or
 * page content. Each request waits {@link Pace} first (a second).
 *
 * `oracle.test.ts` runs it offline against a scripted portal.
 */
import type { LiveSample } from "@kliko/pdok/testing"
import * as Context from "effect/Context"
import type * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import type * as Cookies from "effect/http/Cookies"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"

export const PORTAL = "https://21burgerportaal.mendixcloud.com"
const USER_AGENT = "kliko-burgerportaal-live-test (+https://github.com/nkootstra/kliko)"

/** The portal answered in a way the oracle does not know: says what, in fixed words, never the page or a value. */
export class OracleError extends Schema.TaggedError<OracleError>()("OracleError", { what: Schema.String }) {}

/** One collection the portal shows: its Amsterdam day and the stream's name as the portal writes it. */
export interface PortalDay {
  readonly date: string
  readonly label: string
}

/**
 * Why the portal shows no calendar for an address, in fixed words (never a value), one per path that gives up:
 * - `validation`: the search answered with a validation message (the unit's own search, or the bare number's);
 * - `no unit list`: a unit refused in the form, and its bare number lists no units;
 * - `no listed unit matches`: the list has no unit with that letter and addition, field by field;
 *   `… (one does with letter and addition joined)` when exactly one does once both are joined, case, spaces and
 *   hyphens ignored (the SDK's rule): the portal writes the unit differently, not that it lacks it;
 * - `several listed units match`: more than one, never one picked;
 * - `no page`: a plain number's search opens no page (a unit's opens its list instead, see above);
 * - `no page after the unit choice`: the unit chosen from the list opens no page.
 */
export type UnknownReason =
  | "validation on the unit's search"
  | "validation on the bare number"
  | "no unit list"
  | "no listed unit matches"
  | "no listed unit matches (one does with letter and addition joined)"
  | "several listed units match"
  | "no page"
  | "no page after the unit choice"

export interface PortalCalendar {
  /** Whether the portal shows a calendar page for the address at all. */
  readonly known: boolean
  /** When it does not: which path gave up. */
  readonly unknownBecause?: UnknownReason
  /**
   * With `no unit list`, when the bare number opens a calendar: its days, from `from` on. The live test compares
   * them with Kliko's days for the unit, counts only, so a run says what Kliko tells a unit the portal can't find.
   */
  readonly bareNumberDays?: ReadonlyArray<PortalDay>
  /** Every collection from `from` on, each day and stream once. */
  readonly days: ReadonlyArray<PortalDay>
  /** Whether the unit was taken from the bare number's unit list, its own search having opened no page (RMN's form). */
  readonly viaUnitList: boolean
}

/** The portal slug of a registry entry's website (`…/p/<slug>/landing/`). */
export const slugOf = (website: string): string | undefined => /\/p\/([a-z0-9-]+)\/landing\/$/.exec(website)?.[1]

const Json = Schema.Record(Schema.String, Schema.Unknown)
const MxObject = Schema.Struct({
  guid: Schema.String,
  objectType: Schema.String,
  attributes: Schema.Record(Schema.String, Json)
})
type MxObject = typeof MxObject.Type
const Instruction = Schema.Struct({
  type: Schema.String,
  args: Schema.optionalKey(Schema.Struct({ FormPath: Schema.optionalKey(Schema.String) }))
})
const XasAnswer = Schema.Struct({
  csrftoken: Schema.optionalKey(Schema.String),
  // Kept whole: the portal wants its objects back exactly as it sent them.
  objects: Schema.optionalKey(Schema.Array(Json)),
  changes: Schema.optionalKey(Schema.Record(Schema.String, Schema.Record(Schema.String, Json))),
  instructions: Schema.optionalKey(Schema.Array(Instruction)),
  datavalidation: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.Unknown)))
})
type XasAnswer = typeof XasAnswer.Type
const decodeAnswer = Schema.decodeUnknownEffect(XasAnswer)
const readObject = Schema.decodeUnknownEffect(MxObject)

/** How long the oracle waits before each request: a second against the live portal, nothing offline. */
export const Pace = Context.Reference<Duration.Input>("@kliko/burgerportaal/test/oracle/Pace", { defaultValue: () => "1 second" })

/**
 * The calendar's group and template, by name, any case: most portals name them "Afvalkalender" (Utrecht's group
 * holds the word, Groningen's in lower case); Tilburg's group is "Kalender/ Afvalgids".
 */
export const CALENDAR_NAME = /afvalkalender|^kalender\b/i

/**
 * Portals that name their calendar otherwise, by slug. Leiden's calls its two templates "Ophaalschema" and their group
 * "Wanneer we het afval in uw straat ophalen (incl. vervangende ophaaldagen)." (read in the pairing surveys of
 * 27 December 2026). Read there only, and only where nothing has a {@link CALENDAR_NAME}: any other portal without a
 * calendar by name stays "portal changed".
 */
const OTHER_NAMES: Readonly<Record<string, RegExp>> = { leiden: /ophaalschema|^\s*wanneer we het afval in uw straat ophalen\b/i }

/** The groups or templates of `slug`'s portal named as a calendar, or by the portal's own other name for one. */
const calendars = <A>(slug: string, all: ReadonlyArray<A>, name: (a: A) => string): ReadonlyArray<A> => {
  const named = all.filter((a) => CALENDAR_NAME.test(name(a)))
  const other = OTHER_NAMES[slug]
  return named.length > 0 || other === undefined ? named : all.filter((a) => other.test(name(a)))
}

/** A group's own name for an error, on one line; one with a digit in it is not written, so it can hold no address. */
const groupName = (name: string): string => /\d/.test(name) ? "(a name with a number)" : name.trim().replace(/\s+/g, " ")

/** The portal's page definitions, by path, fetched once per run: static files naming the operations a page may call. */
const pages = new Map<string, string>()

const OPERATIONS = {
  link: /"path":"Burger_Applicatie\.link","operationId":"([^"]+)"/,
  submit: /"argMap":\{"link":\{[^}]*\},"helper":\{[^}]*\}\},"config":\{"operationId":"([^"]+)"/,
  unit: /"argMap":\{"Adres":\{[^}]*\}\},"config":\{"operationId":"([^"]+)"/,
  group: /"operationId":"([^"]+)","parameters":\[\{"name":"Group"/,
  template: /"operationId":"([^"]+)","parameters":\[\{"name":"Template"/,
  calendar: /"operationId":"([^"]+)","parameters":\[\{"name":"aid"/
}

/** One operation id on a page; a page that no longer has it is "portal changed". */
const operation = (page: string, pattern: RegExp, what: string) => {
  const id = pattern.exec(page)?.[1]
  if (id !== undefined) return Effect.succeed(id)
  // The parameter names the page's operations take (public page configuration, never address data).
  const offered = Array.from(page.matchAll(/"operationId":"[^"]+","parameters":\[\{"name":"([^"]+)"/g), (m) => m[1]).join(" / ")
  return Effect.fail(new OracleError({ what: `portal changed: no ${what} operation (the page offers ${offered === "" ? "none" : offered})` }))
}

const amsterdamDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Amsterdam", year: "numeric", month: "2-digit", day: "2-digit" })

/**
 * The days 21south's portal shows for an address at the organisation `slug`,
 * from `from` (an ISO day) on.
 */
export const portalDays = (slug: string, input: LiveSample.Sampled["input"], from: string) =>
  Effect.gen(function*() {
    const jar = yield* Ref.make<ReadonlyArray<Cookies.Cookie>>([])
    const client = (yield* HttpClient.HttpClient).pipe(
      HttpClient.withCookiesRef(jar),
      HttpClient.mapRequest(HttpClientRequest.setHeader("User-Agent", USER_AGENT)),
      HttpClient.transformResponse(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }))
    )
    const csrf = yield* Ref.make("")
    const objects = new Map<string, { readonly raw: unknown; readonly view: MxObject }>()
    const changes: Record<string, Record<string, Record<string, unknown>>> = {}
    /** The objects each answer brought, by guid: for counts in a diagnostic, never written down. */
    const arrived = new Map<XasAnswer, Set<string>>()
    const merge = (answer: XasAnswer) =>
      Effect.gen(function*() {
        const brought = new Set<string>()
        for (const raw of answer.objects ?? []) {
          const view = yield* readObject(raw).pipe(Effect.mapError(() => new OracleError({ what: "portal object unreadable" })))
          objects.set(view.guid, { raw, view })
          brought.add(view.guid)
        }
        arrived.set(answer, brought)
        for (const [guid, attrs] of Object.entries(answer.changes ?? {})) changes[guid] = { ...changes[guid], ...attrs }
      })
    const value = (o: MxObject, attribute: string): unknown => {
      const changed = changes[o.guid]?.[attribute]
      return changed !== undefined && "value" in changed ? changed["value"] : o.attributes[attribute]?.["value"]
    }
    const text = (o: MxObject, attribute: string) => {
      const v = value(o, attribute)
      return typeof v === "string" ? v : ""
    }
    const ofType = (type: string) =>
      Array.from(objects.values(), (o) => o.view).filter((o) => o.objectType === `Burger_Applicatie.${type}`)

    const xas = (step: string, body: Record<string, unknown>) =>
      Effect.gen(function*() {
        yield* Effect.sleep(yield* Pace)
        const response = yield* client.execute(
          HttpClientRequest.post(`${PORTAL}/xas/`).pipe(
            HttpClientRequest.setHeader("X-Csrf-Token", yield* Ref.get(csrf)),
            HttpClientRequest.bodyText(JSON.stringify(body), "application/json")
          )
        )
        if (response.status !== 200) return yield* new OracleError({ what: `portal HTTP ${response.status} at ${step}` })
        const answer = yield* Effect.flatMap(response.json, decodeAnswer).pipe(
          Effect.mapError(() => new OracleError({ what: `portal answer unreadable at ${step}` }))
        )
        yield* merge(answer)
        return answer
      })
    const call = (step: string, operationId: string, params: Record<string, unknown>) =>
      xas(step, { action: "runtimeOperation", operationId, params, options: {}, changes, objects: Array.from(objects.values(), (o) => o.raw) })
    const page = (answer: XasAnswer, ending: string) =>
      Effect.gen(function*() {
        const path = (answer.instructions ?? []).flatMap((i) => i.type === "open_form" && i.args?.FormPath !== undefined ? [i.args.FormPath] : [])[0]
        if (path === undefined || !path.endsWith(ending)) return undefined
        const held = pages.get(path)
        if (held !== undefined) return held
        yield* Effect.sleep(yield* Pace)
        const response = yield* client.get(`${PORTAL}/pages/nl_NL/${path}`)
        if (response.status !== 200) return yield* new OracleError({ what: `portal page HTTP ${response.status}` })
        const xml = yield* response.text
        pages.set(path, xml)
        return xml
      })
    const required = (xml: string | undefined, what: string) =>
      xml === undefined ? Effect.fail(new OracleError({ what: `portal changed: no ${what} page` })) : Effect.succeed(xml)
    const unknown = (unknownBecause: UnknownReason): PortalCalendar => ({ known: false, days: [], viaUnitList: false, unknownBecause })

    // 1. A session, opened at the organisation's own landing page.
    const session = yield* xas("session", {
      action: "get_session_data",
      params: {
        hybrid: false,
        offline: false,
        referrer: `/${slug}/landing/`,
        profile: "",
        timezoneoffset: -60,
        timezoneId: "Europe/Amsterdam",
        preferredLanguages: ["nl-NL"],
        version: 2
      }
    })
    yield* Ref.set(csrf, session.csrftoken ?? "")
    const landing = yield* required(yield* page(session, ".page.xml"), "landing")

    // 2. The address form: the postcode, number, letter and addition in the portal's own fields.
    yield* call("form", yield* operation(landing, OPERATIONS.link, "address form"), {})
    const [helper] = ofType("helper")
    const [link] = ofType("link")
    if (helper === undefined || link === undefined) return yield* new OracleError({ what: "portal changed: no address form" })
    const search = (withUnit: boolean) =>
      Effect.gen(function*() {
        changes[helper.guid] = {
          ...changes[helper.guid],
          adres: { value: input.postCode.replace(/\s/g, "").toUpperCase() },
          housenummer: { value: String(input.houseNumber) },
          ...(withUnit
            ? {
              ...(input.houseLetter === "" ? {} : { huisnummerletter: { value: input.houseLetter } }),
              ...(input.addition === "" ? {} : { housenummeraddition: { value: input.addition } })
            }
            : { huisnummerletter: { value: "" }, housenummeraddition: { value: "" } })
        }
        return yield* call("search", yield* operation(landing, OPERATIONS.submit, "address search"), {
          link: { guid: link.guid },
          helper: { guid: helper.guid }
        })
      })
    // Some portals (RMN's) refuse a letter or an addition in the form, with a message ("deze postcode valt niet
    // binnen het … van de gemeente") and no page; asked for the bare number they list its units, the letter and
    // the addition apart (step 3). A unit is then taken only from that list: a bare number without a list is
    // not the unit asked for, so its days are never used.
    const first = yield* search(true)
    const hasUnit = input.houseLetter !== "" || input.addition !== ""
    const retried = hasUnit && (first.datavalidation ?? []).length === 0 && (yield* page(first, ".page.xml")) === undefined
    const submitted = retried ? yield* search(false) : first
    if ((submitted.datavalidation ?? []).length > 0) return unknown(retried || !hasUnit ? "validation on the bare number" : "validation on the unit's search")

    /** Several readings of one calendar (templates or result sets of one name): they must list the same days. */
    const agreed = (readings: ReadonlyArray<ReadonlyArray<PortalDay>>, what: string) => {
      const [first, ...rest] = readings
      if (first === undefined) return Effect.fail(new OracleError({ what: "portal changed: no Afvalkalender" }))
      const keyOf = (days: ReadonlyArray<PortalDay>) => days.map((d) => `${d.date}|${d.label}`).sort().join("\n")
      return rest.some((days) => keyOf(days) !== keyOf(first))
        ? Effect.fail(new OracleError({ what: `portal changed: ${readings.length} ${what} list different days` }))
        : Effect.succeed(first)
    }

    /**
     * Steps 4 and 5 from an address's own page: its calendar's days from `from` on. `opened` is the answer that opened
     * the page, and `via` how the oracle got there, both for the diagnostic below only.
     */
    const readCalendar = (groupsPage: string, opened: XasAnswer, via: string) =>
      Effect.gen(function*() {
        // 4. The calendar's group, then its template, then the calendar itself. Some portals (RMN's) have no groups:
        // the address leads straight to the templates (credit: straatbeeld). One calendar group, or several under one
        // and the same name (Albrandswaard's page after a unit choice lists its group twice, 18 December 2026): each
        // is read, and they must list the same days. None, or several names, is "portal changed", never a guess.
        if (!OPERATIONS.group.test(groupsPage)) {
          // Leiden's portal opens the calendar at once for an address with no other service (pairing survey of
          // 27 December 2026). Read only on such a portal, and only where the templates that came with it are all the
          // calendar's by name: any other portal's stays "portal changed".
          if (OTHER_NAMES[slug] !== undefined && !OPERATIONS.template.test(groupsPage) && OPERATIONS.calendar.test(groupsPage)) {
            const shown = ofType("Template")
            if (shown.length > 0 && calendars(slug, shown, (t) => text(t, "Naam")).length === shown.length) {
              return yield* fromTemplates(groupsPage, opened, undefined)
            }
          }
          return yield* fromTemplates(groupsPage, undefined, undefined)
        }
        const all = ofType("Group")
        const groups = calendars(slug, all, (g) => text(g, "Omschrijving"))
        const sameName = new Set(groups.map((g) => text(g, "Omschrijving").trim().toLowerCase())).size === 1
        if (groups.length === 0 || !sameName) {
          // Counts and the portal's own group names only (as for templates below): how many groups are named as
          // a calendar, of how many, how many of those came with the answer that opened this page, and the path.
          const fresh = arrived.get(opened) ?? new Set<string>()
          // With none, every group's name, so a new layout can be read.
          const names = (groups.length === 0 ? all : groups).map((g) => groupName(text(g, "Omschrijving"))).join(" / ")
          return yield* new OracleError({
            what: `portal changed: no single calendar group (${groups.length} of ${all.length} groups${names === "" ? "" : ` ${names}`}, ${groups.filter((g) => fresh.has(g.guid)).length} in the opening answer; ${via})`
          })
        }
        /** One group's calendar; with several groups, only the templates its own answer brought (`scoped`). */
        const viaGroup = (group: MxObject, scoped: boolean) =>
          Effect.gen(function*() {
            const templates = yield* call("group", yield* operation(groupsPage, OPERATIONS.group, "group"), { Group: { guid: group.guid } })
            const templatesPage = yield* required(yield* page(templates, ".page.xml"), "templates")
            return yield* fromTemplates(templatesPage, templates, scoped ? arrived.get(templates) ?? new Set<string>() : undefined)
          })
        const [only] = groups
        if (groups.length === 1 && only !== undefined) return yield* viaGroup(only, false)
        return yield* agreed(yield* Effect.forEach(groups, (g) => viaGroup(g, true)), "calendar groups of one name")
      })

    /**
     * The calendar from a templates page (or a calendar page opened at once): `answer` is the
     * group's answer, or the address's own where that opened the calendar at once,
     * `scope` the templates to choose from (every template seen, when undefined).
     */
    const fromTemplates = (templatesPage: string, answer: XasAnswer | undefined, scope: ReadonlySet<string> | undefined) =>
      Effect.gen(function*() {
        const step = { answer }
        /** The days the calendar page shows for one result set (`aid`). */
        const readSet = (calendarPage: string, results: MxObject) =>
          Effect.gen(function*() {
            const calendar = yield* call("calendar", yield* operation(calendarPage, OPERATIONS.calendar, "calendar"), {
              aid: { value: text(results, "aid") }
            })

            // 5. Each planned collection: its Amsterdam day must be the day its match key names.
            const returned = new Set((calendar.objects ?? []).map((raw) => raw["guid"]))
            const days = yield* Effect.forEach(
              ofType("FractieSet_Planning").filter((o) => returned.has(o.guid)),
              (planning) => {
                const at = value(planning, "Van")
                if (typeof at !== "number") return Effect.fail(new OracleError({ what: "a collection without a day" }))
                const date = amsterdamDay.format(at)
                const [year, month, day] = date.split("-").map(Number)
                if (text(planning, "MatchKey") !== `${day}-${month}-${year}`) {
                  return Effect.fail(new OracleError({ what: "a collection's day and match key disagree" }))
                }
                return Effect.succeed({ date, label: text(planning, "FractieOmschrijving") })
              }
            )
            const seen = new Set<string>()
            return days.filter((d) => {
              const key = `${d.date}|${d.label}`
              if (seen.has(key)) return false
              seen.add(key)
              return d.date >= from
            })
          })

        /**
         * The calendar on a calendar page, from the result sets `answer` returned (never another step's). Breda's
         * group returns one per "Afvalkalender" template: each is read, and they must list the same days.
         */
        const readDays = (calendarPage: string, answer: XasAnswer) =>
          Effect.gen(function*() {
            const answered = new Set((answer.objects ?? []).map((raw) => raw["guid"]))
            const sets = ofType("ResultSet_Templates").filter((o) => answered.has(o.guid))
            if (sets.length === 0) {
              // The object types the step returned (the portal's own type names, never address data).
              const types = Array.from(new Set((answer.objects ?? []).flatMap((raw) => typeof raw["objectType"] === "string" ? [raw["objectType"].replace("Burger_Applicatie.", "")] : []))).join(" / ")
              return yield* new OracleError({ what: `portal changed: no result set (types ${types === "" ? "none" : types})` })
            }
            return yield* agreed(yield* Effect.forEach(sets, (set) => readSet(calendarPage, set)), "result sets")
          })

        // Breda's and Moerdijk's portals: the calendar's group opens its calendar at once, with no template to choose.
        if (step.answer !== undefined && !OPERATIONS.template.test(templatesPage) && OPERATIONS.calendar.test(templatesPage)) {
          return yield* readDays(templatesPage, step.answer)
        }
        const candidates = calendars(slug, ofType("Template").filter((t) => scope === undefined || scope.has(t.guid)), (t) => text(t, "Naam"))
        // An exact "Afvalkalender" wins over other calendar-like names, so a second "Kalender …" template is no guess.
        const exactTemplates = candidates.filter((t) => text(t, "Naam").trim().toLowerCase() === "afvalkalender")
        const chosen = exactTemplates.length > 0 ? exactTemplates : candidates
        // Several templates under one and the same name (Breda's two "Afvalkalender", Moerdijk's two "Gemeente
        // Moerdijk Afvalkalender"): each is read, and they must list the same days, or the portal changed. Several
        // different calendar-like names stay a loud failure, never one picked.
        const sameName = new Set(chosen.map((t) => text(t, "Naam").trim().toLowerCase())).size === 1
        if (chosen.length === 0 || !sameName) {
          // The portal's own template names (public labels, never address data), so a new layout can be read.
          const names = ofType("Template").map((t) => text(t, "Naam").trim())
          return yield* new OracleError({ what: `portal changed: no Afvalkalender (${chosen.length} of templates ${names.join(" / ")})` })
        }
        const readTemplate = (guid: string) =>
          Effect.gen(function*() {
            const template = yield* call("template", yield* operation(templatesPage, OPERATIONS.template, "template"), { Template: { guid } })
            return yield* readDays(yield* required(yield* page(template, ".page.xml"), "calendar"), template)
          })
        return yield* agreed(yield* Effect.forEach(chosen, (t) => readTemplate(t.guid)), "calendar templates of one name")
      })

    // 3. A number with several units: the portal lists them, the letter and the addition apart.
    const units = yield* page(submitted, "MeerdereAdressen.page.xml")
    if (retried && units === undefined) {
      // What the portal shows the bare number instead, so a live run can say whether Kliko's days for the unit
      // are the bare number's (counts only).
      const barePage = yield* page(submitted, ".page.xml")
      const bare = barePage === undefined ? undefined : yield* readCalendar(barePage, submitted, "the bare number's page")
      return bare === undefined ? unknown("no unit list") : { ...unknown("no unit list"), bareNumberDays: bare }
    }
    const joined = (letter: string, addition: string) => `${letter}${addition}`.replace(/[\s-]/g, "").toUpperCase()
    const located = units === undefined ? submitted : yield* Effect.gen(function*() {
      const listed = ofType("Adres")
      const exact = listed.filter((unit) =>
        text(unit, "Letter").trim().toUpperCase() === input.houseLetter.toUpperCase() &&
        text(unit, "Toevoeging").trim().toUpperCase() === input.addition.toUpperCase()
      )
      const [only] = exact
      if (exact.length > 1) return unknown("several listed units match")
      if (only === undefined) {
        const wanted = joined(input.houseLetter, input.addition)
        const loose = listed.filter((unit) => joined(text(unit, "Letter"), text(unit, "Toevoeging")) === wanted)
        return unknown(loose.length === 1 ? "no listed unit matches (one does with letter and addition joined)" : "no listed unit matches")
      }
      return yield* call("unit", yield* operation(units, OPERATIONS.unit, "unit choice"), { Adres: { guid: only.guid } })
    })
    if ("known" in located) return located
    const groupsPage = yield* page(located, ".page.xml")
    if (groupsPage === undefined) return unknown(units === undefined ? "no page" : "no page after the unit choice")

    const unique = yield* readCalendar(groupsPage, located, units !== undefined ? "after the unit choice" : retried ? "the bare number's page" : hasUnit ? "the unit's own page" : "the address's page")
    return { known: true, days: unique, viaUnitList: retried } satisfies PortalCalendar
  }).pipe(Effect.catchTags({ HttpClientError: (e) => Effect.fail(new OracleError({ what: `portal ${e.reason._tag}` })) }))
