/**
 * Contract test against the real site: the proof behind the registry, and the
 * canary for upstream drift. Skipped unless `KLIKO_LIVE=1`.
 *
 * For every served municipality it picks random addresses from PDOK at run
 * time, and as many again among the units with an addition, and asks the full
 * stack (PDOK locator, the Reinis collector) about them. Every sampled home is
 * then looked up again by this file's own oracle, which shares no code with
 * the SDK, in its own session with its own cookie jar, the way Reinis's
 * calendar page does:
 *
 * - the calendar page (`/kalender`), which Reinis renders on its server from
 *   its own data: every day it shows from today to the end of its window
 *   (to the end of a month, which on 17 December 2026 was the end of December
 *   2027), cut at the 365 days Kliko was asked for, must be exactly Kliko's,
 *   stream for stream, read with this file's own parser and stream table;
 * - the calendar route that page reads (`/api/proxy/pickups/calendar`) for
 *   the coming year, read with this file's own parser and stream table and
 *   cut at Reinis's own `publishedThrough`: every published day it lists must
 *   be exactly Kliko's, and it is the check of where Reinis's calendar ends
 *   (`publishedThrough`), which the page does not say.
 *
 * A home Kliko cannot find is checked on the site too: the site must not find
 * it either (or must answer with another unit, which Kliko rightly refuses).
 *
 * Addresses, Reinis's address ids, session cookies and responses are never
 * written down or logged: only counts are, and the stream ids no rule covers.
 *
 * Reinis publishes no rate limit; the test keeps to about one request a second.
 *
 *   KLIKO_LIVE=1 bun run test
 *   KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=30 bun run test           # more addresses per municipality
 *   KLIKO_LIVE=1 KLIKO_LIVE_REPORT=/tmp/reinis.jsonl ...       # counts per municipality, one JSON line each
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Calendar, Municipality, PickupType, PlainDate, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import { Pdok } from "@kliko/pdok"
import { LiveOutcome, LiveSample, PublicationWatch } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import * as Cookies from "effect/http/Cookies"
import * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientError from "effect/http/HttpClientError"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import { collectors, Registry, Reinis, toCollector } from "../src/index.ts"
import * as Watches from "./watches.ts"

const http = FetchHttpClient.layer
const sdk = Reinis.layer.pipe(Layer.provide(http))

/** The full stack: PDOK routes, the Reinis collector answers. */
const stack = Calendar.layer(collectors).pipe(
  Layer.provide(ResponseCache.layerNone),
  Layer.provide(Pdok.layer().pipe(Layer.provide(http))),
  Layer.provideMerge(sdk),
  Layer.provideMerge(http)
)

/** What happened to one address, as a tag: errors are reduced to their tag, so a failure never prints the address. */
type Outcome =
  | "nextYear" // resolved at Reinis; regular pickups after January next year
  | "thisYearOnly" // resolved; pickups, but none next calendar year
  | "noSchedule" // resolved; Reinis says no rounds at the door (or only unmapped titles)
  | "noData" // resolved; Reinis has no published day for the address in the coming year and does not say it has no rounds (its page shows no days either), and Kliko says Reinis's calendar can't be read
  | "elsewhere" // resolved at another collector
  | "missedPlain" // not found, no letter or addition; the site does not find it either
  | "missedSuffix" // not found, with a letter or addition; the site does not find it either
  | "siteChoosesOtherUnit" // not found by Kliko; the site answers with another unit at the number
  | "siteFindsKlikoMisses" // not found by Kliko, but the site finds exactly this address
  | `failed:${string}` // anything else, by error tag, twice in a row

/** Stream ids no rule maps, seen and accepted as "check with your collector". None so far. */
const KNOWN_UNMAPPED: ReadonlyArray<string> = []

/** The calendar page's stream ids as Kliko names them: the oracle's own table, not the SDK's. */
const PAGE_KEYS: Record<string, string> = { rest: "GREY", gft: "GREEN", opk: "PAPER", pmd: "PACKAGES", kerstbomen: "TREE" }


const SITE = "https://reinis.nl"
/** The address form's action id, as Reinis's own page sends it (read from the site's script). */
const FORM_ACTION = "40e9e910c92ad2df3a6e7323c73dc0a3658eb0fb12"
const USER_AGENT = "kliko-reinis-live-test (+https://github.com/nkootstra/kliko)"

/** The site answered in a way this test does not know: says what, never the page. */
class OracleError extends Schema.TaggedError<OracleError>()("OracleError", { what: Schema.String }) {}

const compact = (value: unknown) => String(value ?? "").replace(/[^A-Za-z0-9]/g, "").toUpperCase()

/** The calendar page's own days, from the props its calendar is rendered with. */
const readPage = (html: string) =>
  Effect.gen(function*() {
    // The window's ends must be whole days: a change of form (a month, a time) finds no calendar and fails.
    const found = /\\"initial\\":\{\\"days\\":(\[.*?\]),\\"months\\":\{\\"from\\":\\"(\d{4}-\d{2}-\d{2})\\",\\"to\\":\\"(\d{4}-\d{2}-\d{2})\\"\}/.exec(html)
    if (found === null) return yield* new OracleError({ what: "no calendar on the page" })
    const unavailable = /\\"todayKey\\":\\"[\d-]+\\",\\"unavailable\\":true/.test(html)
    if (unavailable) return yield* new OracleError({ what: "the page says the calendar could not be loaded" })
    const days = yield* Effect.try({
      try: () => JSON.parse((found[1] ?? "").replace(/\\"/g, "\"")) as ReadonlyArray<{ date: string; pickups: ReadonlyArray<{ streamId: string }> }>,
      catch: () => new OracleError({ what: "the page's days are not JSON" })
    })
    return {
      to: found[3] ?? "",
      days: Arr.dedupe(days.flatMap((d) => d.pickups.map((p) => `${d.date}|${PAGE_KEYS[p.streamId] ?? p.streamId}`)))
    }
  })

/** The last day both the page's window and the range Kliko was asked for cover (ISO days compare as strings). */
export const overlapEnd = (pageTo: string, askedTo: string): string => pageTo < askedTo ? pageTo : askedTo

/**
 * Where the oracle stops: the coming year's `publishedThrough`; without it (Reinis sends it only when
 * a range runs past it, and not on every such range), the earliest the later years read say; without
 * any, 31 December of today's year.
 */
/**
 * What a far probe says about where Reinis's calendar ends, as Kliko reads it: the coming year's end
 * when it states one (Kliko then never reads the far year, so a silent far year changes nothing), else
 * the far year's, else a later year's (`laterSays`); `silent` only when the far year has days and no
 * answer states an end, which is when Kliko falls back to this year's days.
 */
export const farVerdict = (
  coming: string | undefined,
  far: { readonly publishedThrough: string | undefined; readonly days: number; readonly further: ReadonlyArray<string | undefined> }
): "says" | "laterSays" | "silent" =>
  coming !== undefined || far.publishedThrough !== undefined
    ? "says"
    : Arr.some(far.further, (d) => d !== undefined)
    ? "laterSays"
    : far.days === 0
    ? "says"
    : "silent"

/** The years after the far one the oracle reads while each answer is silent, as many as the SDK (its own count, not the SDK's). */
const FURTHER = 2

const endOf = (today: string, coming: string | undefined, ...later: ReadonlyArray<string | undefined>): string =>
  coming ?? Arr.reduce(later, undefined as string | undefined, (min, d) => (d !== undefined && (min === undefined || d < min) ? d : min)) ??
    `${today.slice(0, 4)}-12-31`

/** The calendar route's own days for a range: every pickup under its day, cut at `publishedThrough`, or at `end` without it. */
const readRoute = (body: unknown, end?: string) =>
  Effect.gen(function*() {
    type Day = { date: string; pickups: ReadonlyArray<{ date: string; streamId: string }> }
    const answer = body as { ok?: boolean; data?: { days?: ReadonlyArray<Day>; noKerbsideRounds?: boolean; publishedThrough?: string } }
    const listed: ReadonlyArray<Day> | undefined = answer.data?.days
    if (answer.ok !== true || listed === undefined) return yield* new OracleError({ what: "the calendar route answered in another form" })
    const days = listed.flatMap((d) => d.pickups.map((p) => `${p.date}|${PAGE_KEYS[p.streamId] ?? p.streamId}`))
    const through = answer.data?.publishedThrough ?? end
    return {
      days: Arr.dedupe(through === undefined ? days : days.filter((d) => d.slice(0, 10) <= through)),
      noRounds: answer.data?.noKerbsideRounds === true,
      publishedThrough: answer.data?.publishedThrough
    }
  })

type Site =
  | { readonly found: false; readonly otherUnit: boolean }
  | {
    readonly found: true
    readonly page: { readonly to: string; readonly days: ReadonlyArray<string> }
    /** The coming year's published days from the calendar route. */
    readonly route: ReadonlyArray<string>
    readonly noRounds: boolean
    /** Where Reinis says its published calendar ends, when the coming year runs past it. */
    readonly publishedThrough: string | undefined
    /** Only when asked: the route's answer for the year after the coming one, which must say where the calendar ends. */
    readonly far: Option.Option<{
      readonly publishedThrough: string | undefined
      readonly days: number
      /** Read only while the far year and every one before was silent: the years after it, at most {@link FURTHER}. */
      readonly further: ReadonlyArray<string | undefined>
    }>
  }

/**
 * The oracle: what Reinis's own site shows for an address. One session per address, with its own
 * cookie jar, never shared, stored or logged; redirects are not followed.
 */
const siteDays = (input: LiveSample.Sampled["input"], probeFar = false) =>
  Effect.gen(function*() {
    const jar = yield* Ref.make<ReadonlyArray<Cookies.Cookie>>([])
    const client = (yield* HttpClient.HttpClient).pipe(
      HttpClient.withCookiesRef(jar),
      HttpClient.mapRequest(HttpClientRequest.setHeader("User-Agent", USER_AGENT)),
      HttpClient.transformResponse(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }))
    )
    const suffix = `${input.houseLetter}${input.addition}`
    const form = { postcode: input.postCode.replace(/\s/g, "").toUpperCase(), huisnummer: String(input.houseNumber), ...(suffix === "" ? {} : { toev: suffix }) }
    const answer = yield* client.execute(HttpClientRequest.post(`${SITE}/postcode`).pipe(
      HttpClientRequest.setHeaders({ "Next-Action": FORM_ACTION, Accept: "text/x-component" }),
      HttpClientRequest.bodyText(JSON.stringify([form]), "text/plain;charset=UTF-8")
    ))
    if (answer.status !== 200) return yield* new OracleError({ what: `form HTTP ${answer.status}` })
    const result = /(?:^|\n)1:(\{"ok":.*\})\s*(?:\n|$)/.exec(yield* answer.text)?.[1]
    if (result === undefined) return yield* new OracleError({ what: "no answer from the form" })
    if (result.startsWith("{\"ok\":false")) {
      if (/ADDRESS_NOT_FOUND|ADDRESS_OUT_OF_REGION|ADDRESS_FORBIDDEN/.test(result)) return { found: false, otherUnit: false } satisfies Site
      return yield* new OracleError({ what: "the form refused with another code" })
    }
    const addressId = /"addressId":"([0-9a-f-]{36})"/.exec(result)?.[1]
    const chosen = Option.getOrUndefined(Cookies.getValue(answer.cookies, "scoop_address"))
    if (addressId === undefined || chosen === undefined) return yield* new OracleError({ what: "the form's answer names no address" })
    const echo = yield* Effect.try({ try: () => JSON.parse(chosen) as Record<string, unknown>, catch: () => new OracleError({ what: "the chosen address is not JSON" }) })
    if (compact(echo["postcode"]) !== form.postcode || String(echo["huisnummer"]) !== form.huisnummer) {
      return yield* new OracleError({ what: "the site chose another number" })
    }
    if (compact(echo["toevoeging"]) !== compact(suffix)) return { found: false, otherUnit: true } satisfies Site
    yield* Effect.sleep("1 second")
    const pageResponse = yield* client.get(`${SITE}/kalender`)
    if (pageResponse.status !== 200) return yield* new OracleError({ what: `page HTTP ${pageResponse.status}` })
    const page = yield* readPage(yield* pageResponse.text)
    yield* Effect.sleep("1 second")
    const today = yield* PlainDate.today()
    const routeResponse = yield* client.get(`${SITE}/api/proxy/pickups/calendar`, {
      urlParams: { addressId, from: today, to: PlainDate.addDays(today, 365) },
      headers: { Accept: "application/json" }
    })
    if (routeResponse.status !== 200) return yield* new OracleError({ what: `route HTTP ${routeResponse.status}` })
    const comingBody = yield* routeResponse.json
    const comingRaw = yield* readRoute(comingBody)
    // The year after the coming one, which runs past any calendar Reinis has published: whenever the
    // coming year does not say where the calendar ends, and once per run in any case.
    const askRoute = (from: number, to: number, what: string) =>
      Effect.gen(function*() {
        yield* Effect.sleep("1 second")
        const response = yield* client.get(`${SITE}/api/proxy/pickups/calendar`, {
          urlParams: { addressId, from: PlainDate.addDays(today, from), to: PlainDate.addDays(today, to) },
          headers: { Accept: "application/json" }
        })
        if (response.status !== 200) return yield* new OracleError({ what: `${what} route HTTP ${response.status}` })
        const body = (yield* response.json) as { data?: { days?: ReadonlyArray<unknown>; publishedThrough?: string } }
        return { publishedThrough: body.data?.publishedThrough, days: body.data?.days?.length ?? 0 }
      })
    // The years after the far one, one at a time, while none says where the calendar ends (as the SDK reads them).
    const askFurther = (index: number): Effect.Effect<ReadonlyArray<string | undefined>, OracleError | HttpClientError.HttpClientError> =>
      index > FURTHER
        ? Effect.succeed([])
        : Effect.flatMap(askRoute(366 * index + 366, 366 * index + 731, "further"), (answer) =>
          answer.publishedThrough !== undefined
            ? Effect.succeed([answer.publishedThrough])
            : Effect.map(askFurther(index + 1), (rest) => [undefined, ...rest]))
    // The year after the coming one, which runs past any calendar Reinis has published: whenever the
    // coming year does not say where the calendar ends, and once per run in any case.
    const far = probeFar || (comingRaw.publishedThrough === undefined && comingRaw.days.length > 0 && !comingRaw.noRounds)
      ? yield* Effect.gen(function*() {
        const answer = yield* askRoute(366, 731, "far")
        // As the SDK: the years after the far one only while the coming year and the far year are both silent.
        const further = answer.publishedThrough === undefined && comingRaw.publishedThrough === undefined ? yield* askFurther(1) : []
        return Option.some({ ...answer, further })
      })
      : Option.none()
    const farRead = Option.getOrUndefined(far)
    const route = yield* readRoute(comingBody, endOf(today, comingRaw.publishedThrough, farRead?.publishedThrough, ...(farRead?.further ?? [])))
    return { found: true, page, route: route.days, noRounds: route.noRounds, publishedThrough: route.publishedThrough, far } satisfies Site
  }).pipe(Effect.catchTags({
    HttpClientError: (e) => Effect.fail(new OracleError({ what: `site ${e.reason._tag}` }))
  }))

interface Tallies {
  readonly seen: Array<string>
  readonly pageFidelity: Array<string>
  readonly routeFidelity: Array<string>
  readonly empty: Array<"emptyOnBoth" | "emptyInKlikoOnly">
  readonly publishedThrough: Array<string>
  /**
   * The far probe's answers: whether the far year said where the calendar ends, a later year did
   * (the far year silent), or none did.
   */
  readonly far: Array<"says" | "laterSays" | "silent">
  /** For each home: the kerbside types that stop while another goes on (`CoreTesting.stoppedTypes`). */
  readonly stopped: Array<ReadonlyArray<string>>
}

const classify = (collectorId: string, sampled: LiveSample.Sampled, tallies: Tallies) =>
  Effect.gen(function*() {
    const calendar = yield* Calendar.Calendar
    const today = yield* PlainDate.today()
    const resolved = yield* Effect.result(calendar.resolve(sampled.input))
    if (resolved._tag === "Failure") {
      const error = resolved.failure
      if (error._tag !== "AddressNotFound" && error._tag !== "AmbiguousAddress") return yield* Effect.fail(error)
      // Kliko says "not found": the site must not find this address either.
      const site = yield* siteDays(sampled.input)
      if (site.found) return "siteFindsKlikoMisses" satisfies Outcome
      if (site.otherUnit) return "siteChoosesOtherUnit" satisfies Outcome
      return (sampled.hasSuffix ? "missedSuffix" : "missedPlain") satisfies Outcome
    }
    const at = resolved.success
    if (at.collector.id !== collectorId) return "elsewhere" satisfies Outcome
    const to = PlainDate.addDays(today, 365)
    const asked = yield* Effect.result(calendar.pickups(at, { from: today, to }))
    // The far probe at least once per sample (the first home with days at the door), and for every home whose coming year is silent.
    const site = yield* siteDays(sampled.input, tallies.far.length === 0 && Arr.isReadonlyArrayNonEmpty(asked._tag === "Success" ? asked.success : []))
    if (!site.found) return yield* new OracleError({ what: "the site does not find an address Kliko found" })
    Option.map(site.far, (far) => {
      const later = Arr.filter(far.further, (d): d is string => d !== undefined)
      tallies.far.push(farVerdict(site.publishedThrough, far))
      if (far.publishedThrough !== undefined) tallies.publishedThrough.push(far.publishedThrough)
      tallies.publishedThrough.push(...later)
    })
    if (site.publishedThrough !== undefined) tallies.publishedThrough.push(site.publishedThrough)
    if (site.route.length === 0 && !site.noRounds) {
      // Reinis has no published day for this address and does not say it has no rounds: Kliko must
      // say Reinis's calendar can't be read, never "no pickups", and the page must not show days either.
      if (site.page.days.length > 0) return yield* new OracleError({ what: "the page shows days the route does not" })
      const unavailable = asked._tag === "Failure" && asked.failure._tag === "CollectorUnavailable" && asked.failure.reason === "noDays"
      return unavailable ? "noData" satisfies Outcome : yield* new OracleError({ what: "Kliko answered for an address without data" })
    }
    if (asked._tag === "Failure") return yield* Effect.fail(asked.failure)
    const pickups = asked.success
    const shown = Arr.dedupe(Arr.map(pickups, (p) => `${p.date}|${PickupType.key(p.type)}`))
    // The page: every day it shows from today to the end of its window, and no other. Its window runs
    // to the end of a month, past the 365 days Kliko was asked for: compare only the days both cover.
    const pageEnd = overlapEnd(site.page.to, to)
    tallies.pageFidelity.push(CoreTesting.compareDays(
      Arr.filter(site.page.days, (d) => d.slice(0, 10) >= today && d.slice(0, 10) <= pageEnd),
      Arr.filter(shown, (d) => d.slice(0, 10) <= pageEnd)
    ))
    // The route: every published day it lists for the coming year, and no other.
    tallies.routeFidelity.push(CoreTesting.compareDays(site.route, shown))
    if (shown.length === 0) tallies.empty.push(site.route.length === 0 ? "emptyOnBoth" : "emptyInKlikoOnly")
    tallies.seen.push(...Arr.map(Arr.filter(pickups, (p) => PickupType.PickupType.guards.Unknown(p.type)), (p) => PickupType.key(p.type)))
    const regular = Arr.filter(pickups, (p) => !PickupType.PickupType.guards.Unknown(p.type))
    if (regular.length === 0) return "noSchedule" satisfies Outcome
    // In December, next year must be published: a pickup after January. The rest of the year the
    // calendar must still run ahead (a pickup more than two weeks out).
    const reach = CoreTesting.reach(today, CoreTesting.windowAt(calendar.collectors, at))
    tallies.stopped.push(CoreTesting.stoppedTypes(regular, today, CoreTesting.windowAt(calendar.collectors, at)))
    return (Arr.some(regular, (p) => p.date > reach) ? "nextYear" : "thisYearOnly") satisfies Outcome
  }).pipe(
    Effect.catch((error): Effect.Effect<Outcome> =>
      Effect.succeed(
        // Our own fixed wording, never response content: safe to count.
        error._tag === "CollectorUnavailable"
          ? LiveOutcome.failed(error) satisfies Outcome
          : error._tag === "OracleError"
          ? `failed:oracle ${error.what}` satisfies Outcome
          : `failed:${error._tag}` satisfies Outcome
      ))
  )

const count = (outcomes: ReadonlyArray<Outcome>, outcome: Outcome) => Arr.filter(outcomes, (o) => o === outcome).length

/** Three requests from Kliko and four from the oracle per address (three of them a second apart); two more each, a second apart in the oracle, for a home whose far year is silent. */
const PACE = "4 seconds"

/** Asks about `samples` random addresses in an area, one at a time; returns counts only. */
const sample = (collectorId: string, area: LiveSample.Area, samples: number) =>
  Effect.gen(function*() {
    const tallies: Tallies = { seen: [], pageFidelity: [], routeFidelity: [], empty: [], publishedThrough: [], far: [], stopped: [] }
    const sampled = yield* LiveSample.randomAddresses(area, samples)
    const retried = yield* Effect.forEach(sampled, (s) =>
      CoreTesting.retryFailedOnce(classify(collectorId, s, tallies)).pipe(Effect.tap(() => Effect.sleep(PACE))))
    const outcomes = CoreTesting.outcomesOf(retried)
    return {
      tried: outcomes.length,
      withSuffix: Arr.filter(sampled, (x) => x.hasSuffix).length,
      nextYear: count(outcomes, "nextYear"),
      thisYearOnly: count(outcomes, "thisYearOnly"),
      stoppedTypes: CoreTesting.countStopped(tallies.stopped),
      noSchedule: count(outcomes, "noSchedule"),
      noData: count(outcomes, "noData"),
      elsewhere: count(outcomes, "elsewhere"),
      missedPlain: count(outcomes, "missedPlain"),
      missedSuffix: count(outcomes, "missedSuffix"),
      siteChoosesOtherUnit: count(outcomes, "siteChoosesOtherUnit"),
      siteFindsKlikoMisses: count(outcomes, "siteFindsKlikoMisses"),
      emptyOnBoth: Arr.filter(tallies.empty, (e) => e === "emptyOnBoth").length,
      emptyInKlikoOnly: Arr.filter(tallies.empty, (e) => e === "emptyInKlikoOnly").length,
      failed: Arr.filter(outcomes, (o) => o.startsWith("failed:")),
      flaky: CoreTesting.flakyOf(retried),
      unknownTypes: Arr.dedupe(tallies.seen),
      sameDaysAsPage: Arr.filter(tallies.pageFidelity, (f) => f === "same").length,
      differentFromPage: Arr.filter(tallies.pageFidelity, (f) => f !== "same"),
      sameDaysAsRoute: Arr.filter(tallies.routeFidelity, (f) => f === "same").length,
      differentFromRoute: Arr.filter(tallies.routeFidelity, (f) => f !== "same"),
      farProbes: tallies.far.length,
      // The far year silent, a later one saying where the calendar ends (counted; Kliko reads on as well).
      farSilent: Arr.filter(tallies.far, (f) => f !== "says").length,
      // Every year read silent: Kliko would show only this year's days.
      farAllSilent: Arr.filter(tallies.far, (f) => f === "silent").length,
      // A date, not an address: the earliest end of Reinis's published calendar the sample saw.
      earliestPublishedThrough: tallies.publishedThrough.reduce<string | undefined>((min, d) => (min === undefined || d < min ? d : min), undefined)
    }
  })

const timeoutFor = (samples: number) => 120_000 + samples * 40_000
const SAMPLES = Number(process.env["KLIKO_LIVE_SAMPLES"] ?? "4")

/** Counts only: one JSON line per municipality and stratum, for VERIFICATION.md and the nightly summary. */
const report = (line: Record<string, unknown>) => LiveSample.report({ entry: "reinis", ...line })

type Tally = Effect.Success<ReturnType<typeof sample>>

/** What every stratum must show: nothing failed, the site's days exactly, nothing the site finds and Kliko misses. */
const faithful = (tally: Tally) => {
  assert.deepStrictEqual(tally.failed, [], "no lookup failed")
  assert.deepStrictEqual(tally.differentFromPage, [], "Kliko shows exactly the days and streams Reinis's calendar page shows")
  assert.deepStrictEqual(tally.differentFromRoute, [], "Kliko shows exactly the published days and streams Reinis's calendar route lists")
  assert.strictEqual(tally.siteFindsKlikoMisses, 0, "no address the site finds is 'not found' in Kliko")
  assert.strictEqual(tally.emptyInKlikoOnly, 0, "every home Kliko answers 'no kerbside pickups' has no days on the route either")
  assert.strictEqual(tally.elsewhere, 0, "no address resolves at another collector")
  assert.strictEqual(tally.thisYearOnly, 0, "no address has pickups this year but none next year")
  // An unmapped stream is "check with your collector": a new one must be looked at, not passed quietly.
  assert.deepStrictEqual(Arr.difference(tally.unknownTypes, KNOWN_UNMAPPED), [], "every stream Reinis dates is mapped or known")
}

/**
 * How close to the end of Reinis's published calendar the nightly check may run before it fails
 * with "due". Kliko stops at that end (the SDK cuts every later day), so past it Kliko answers
 * nothing new for these homes: Reinis must publish its next year first.
 */
const DUE_DAYS = 30

/**
 * Fails when the far probe (the year after the coming one, past anything Reinis has published) and the
 * {@link FURTHER} years after it all came back with days but without `publishedThrough`: Reinis no
 * longer says where its calendar ends, and Kliko would fall back to the last December for that home.
 * A silent far year alone is counted (`farSilent`), not failed: Reinis leaves the field out of some
 * ranges that run past it (18 December 2026), and Kliko reads the later years too.
 */
const assertSaysWhereItEnds = (tally: { readonly farProbes: number; readonly farAllSilent: number }) => {
  assert.isAbove(tally.farProbes, 0, "the run asked Reinis once where its published calendar ends")
  assert.strictEqual(tally.farAllSilent, 0, "due: Reinis no longer says where its published calendar ends (publishedThrough); see .github/live-check.md")
}

/** Fails with "due" when Reinis's published calendar ends within {@link DUE_DAYS} days. */
const assertNotDue = (today: string, earliest: string | undefined) => {
  if (earliest === undefined) return
  const daysLeft = PlainDate.daysBetween(PlainDate.PlainDate.make(today), PlainDate.PlainDate.make(earliest))
  assert.isAbove(
    daysLeft,
    DUE_DAYS,
    `due: Reinis has published its calendar only through ${earliest} (${daysLeft} days from today). ` +
      "Check that it publishes its next year (https://reinis.nl/kalender) and rerun this test (see .github/live-check.md)."
  )
}

/** The oracle's own rules, checked without the network: they guard every live run. */
describe("live oracle rules", () => {
  it("fails with 'due' only within the last days of the published calendar", () => {
    assertNotDue("2026-12-15", undefined)
    assertNotDue("2026-12-15", "2027-12-31")
    assert.throws(() => assertNotDue("2027-12-15", "2027-12-31"), /due: Reinis has published its calendar only through 2027-12-31/)
  })

  it("a probe for a home whose coming year states an end says, even when the far year is silent", () => {
    // From about June 2027 coming years state ends; the run's one probe may then hit a silent far year.
    assert.strictEqual(farVerdict("2028-06-05", { publishedThrough: undefined, days: 40, further: [] }), "says")
    assert.strictEqual(farVerdict(undefined, { publishedThrough: "2028-06-05", days: 40, further: [] }), "says")
    assert.strictEqual(farVerdict(undefined, { publishedThrough: undefined, days: 40, further: [undefined, "2028-06-05"] }), "laterSays")
    assert.strictEqual(farVerdict(undefined, { publishedThrough: undefined, days: 40, further: [undefined, undefined] }), "silent")
    assert.strictEqual(farVerdict(undefined, { publishedThrough: undefined, days: 0, further: [undefined, undefined] }), "says")
  })

  it("fails only when every year read has days but no publishedThrough, or the probe was never made", () => {
    assertSaysWhereItEnds({ farProbes: 1, farAllSilent: 0 })
    assert.throws(() => assertSaysWhereItEnds({ farProbes: 1, farAllSilent: 1 }), /due: Reinis no longer says where its published calendar ends/)
    assert.throws(() => assertSaysWhereItEnds({ farProbes: 0, farAllSilent: 0 }), /asked Reinis once/)
  })

  it.effect("stops at the coming year's end, else the far year's, else this year's, never at no end", () =>
    Effect.gen(function*() {
      assert.strictEqual(endOf("2026-12-15", "2027-01-09", "2028-06-07"), "2027-01-09")
      assert.strictEqual(endOf("2026-12-15", undefined, "2028-06-07"), "2028-06-07")
      assert.strictEqual(endOf("2026-12-15", undefined, undefined), "2026-12-31")
      // The far year silent, a later one stated: its end (18 December 2026, 3 of 12 Voorne aan Zee homes).
      assert.strictEqual(endOf("2026-12-15", undefined, undefined, undefined, "2028-06-07"), "2028-06-07")
      assert.strictEqual(endOf("2026-12-15", undefined, undefined, undefined, undefined), "2026-12-31")
      const day = (date: string) => ({ date, pickups: [{ date, streamId: "gft" }] })
      const days = [day("2026-12-21"), day("2027-12-06"), day("2028-01-03")]
      const silent = yield* readRoute({ ok: true, data: { days } }, endOf("2026-12-15", undefined, undefined))
      assert.deepStrictEqual(silent.days, ["2026-12-21|GREEN"])
      const said = yield* readRoute({ ok: true, data: { days, publishedThrough: "2027-12-31" } }, "2026-12-31")
      assert.deepStrictEqual(said.days, ["2026-12-21|GREEN", "2027-12-06|GREEN"])
    }))
})

const served = Arr.map(Registry.registry.served, (s) => ({ collector: Registry.registry.id, municipality: s.municipality }))

describe("readPage", () => {
  // The page's props as the site escapes them inside its script, with no days: the window's form only.
  const page = (from: string, to: string) =>
    `self.__next_f.push([1,"{\\"initial\\":{\\"days\\":[],\\"months\\":{\\"from\\":\\"${from}\\",\\"to\\":\\"${to}\\"}}"])`

  it.effect("reads a window that ends on a whole day", () =>
    Effect.map(readPage(page("2026-12-01", "2027-12-31")), (read) => assert.strictEqual(read.to, "2027-12-31")))

  it.effect("fails on a window end in another form, never compares against it", () =>
    Effect.gen(function*() {
      const month = yield* Effect.flip(readPage(page("2026-12-01", "2027-12")))
      assert.strictEqual(month.what, "no calendar on the page")
      const time = yield* Effect.flip(readPage(page("2026-12-01", "2027-12-31T00:00")))
      assert.strictEqual(time.what, "no calendar on the page")
    }))
})

describe("overlapEnd", () => {
  it("stops the page comparison at the earlier of the page's last day and the range's", () => {
    // 17 December 2026: Kliko asked through 2027-12-17, the page's window ran to 2027-12-31.
    assert.strictEqual(overlapEnd("2027-12-31", "2027-12-17"), "2027-12-17")
    assert.strictEqual(overlapEnd("2027-11-30", "2027-12-17"), "2027-11-30")
  })
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: every served municipality", () => {
  it.live.each(served)("$collector: $municipality.name", ({ collector, municipality }) =>
    Effect.gen(function*() {
      const tally = yield* sample(collector, { code: municipality.code }, yield* LiveSample.samplesWanted)
      report({ code: municipality.code, ...tally })
      faithful(tally)
      assert.isAbove(tally.nextYear, 0, "random addresses here resolve with next year's pickups")
      assertNotDue(yield* PlainDate.today(), tally.earliestPublishedThrough)
      assertSaysWhereItEnds(tally)
    }).pipe(Effect.provide(stack)), timeoutFor(SAMPLES))
})

/** Units with an addition, where Reinis may answer a bare number with a unit: counted apart, and held to the site's answer. */
describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: units with an addition", () => {
  it.live.each(served)("$collector: $municipality.name, units", ({ collector, municipality }) =>
    Effect.gen(function*() {
      const area = { code: municipality.code, filter: "huisnummertoevoeging:[* TO *]" }
      const tally = yield* sample(collector, area, yield* LiveSample.samplesWanted)
      report({ code: municipality.code, stratum: "units with an addition", ...tally })
      faithful(tally)
    }).pipe(Effect.provide(stack)), timeoutFor(SAMPLES))
})

/** Neighbours Reinis does not collect for: its form must not accept their addresses. */
const NEIGHBOURS = [
  { code: "0599", name: "Rotterdam" },
  { code: "0613", name: "Albrandswaard" },
  { code: "1963", name: "Hoeksche Waard" },
  { code: "1924", name: "Goeree-Overflakkee" }
]

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: neighbours never reach Reinis", () => {
  it.live.each(NEIGHBOURS)("$name is not Reinis's", ({ code }) =>
    Effect.gen(function*() {
      const collector = toCollector(Registry.registry, yield* Reinis)
      const outcomes = yield* Effect.forEach(Arr.makeBy(4, () => code), (c) =>
        LiveSample.someAddress({ code: c }).pipe(
          Effect.flatMap((s) => Effect.orDie(Address.toQuery(s.input))),
          Effect.flatMap(collector.findAddresses),
          // Reduced to a tag first: a surprise success would otherwise print the address.
          Effect.map(() => "found"),
          // PDOK refusing a draw (403, 429) fails the test as itself: never counted as a neighbour's answer.
          Effect.catchIf((error) => !LiveSample.isRefused(error), (error) =>
            Effect.succeed(typeof error === "object" && error !== null && "_tag" in error ? String(error._tag) : "error")),
          Effect.tap(() => Effect.sleep("2 seconds"))
        ))
      report({ code, stratum: "neighbour", notFound: Arr.filter(outcomes, (o) => o === "AddressNotFound").length, tried: outcomes.length })
      assert.deepStrictEqual(outcomes, ["AddressNotFound", "AddressNotFound", "AddressNotFound", "AddressNotFound"])
    }).pipe(Effect.provide(Layer.merge(sdk, http))), 90_000)
})

/** Nissewaard served by a local copy of the registry alone, for its watch: never the Worker's. */
const NISSEWAARD = Municipality.make("1930", "Nissewaard")
const nissewaardStack = Calendar.layer(Effect.map(Effect.service(Reinis), (reinis) =>
  Arr.of(toCollector({ ...Registry.registry, served: Arr.of({ reinisName: NISSEWAARD.name, municipality: NISSEWAARD }), excluded: [] }, reinis))
)).pipe(
  Layer.provide(ResponseCache.layerNone),
  Layer.provide(Pdok.layer().pipe(Layer.provide(http))),
  Layer.provideMerge(sdk),
  Layer.provideMerge(http)
)

/** Homes asked each night: enough to find one still waiting where many do; a clean four is rechecked at 30. */
const NISSEWAARD_HOMES = 4

/** One Nissewaard home, as the watch judges it from Kliko's answer alone (see `watches.ts`); a failure by tag. */
const nissewaardHome = (sampled: LiveSample.Sampled) =>
  Effect.gen(function*() {
    const calendar = yield* Calendar.Calendar
    const today = yield* PlainDate.today()
    const at = yield* calendar.resolve(sampled.input)
    const asked = yield* Effect.result(calendar.pickups(at, { from: today, to: PlainDate.addDays(today, 365) }))
    if (asked._tag === "Failure") {
      const error = asked.failure
      return error._tag === "CollectorUnavailable" && error.detail === "calendar: no collection data"
        ? Watches.noData(today)
        : yield* Effect.fail(error)
    }
    const regular = Arr.filter(asked.success, (p) => !PickupType.PickupType.guards.Unknown(p.type))
    return Watches.judgeDays(Arr.map(regular, (p) => ({ date: p.date, key: PickupType.key(p.type) })), Watches.NISSEWAARD_YEAR)
  }).pipe(
    Effect.catch((error): Effect.Effect<Watches.Home> =>
      Effect.succeed(
        error._tag === "AddressNotFound" || error._tag === "AmbiguousAddress"
          ? "notFound" satisfies Watches.Home
          : error._tag === "CollectorUnavailable"
          ? LiveOutcome.failed(error) satisfies Watches.Home
          : `failed:${error._tag}` satisfies Watches.Home
      ))
  )

const nissewaardSample = (samples: number) =>
  Effect.map(
    Effect.flatMap(LiveSample.randomAddresses({ code: NISSEWAARD.code }, samples), (sampled) =>
      Effect.forEach(sampled, (s) => CoreTesting.retryFailedOnce(nissewaardHome(s)).pipe(Effect.tap(() => Effect.sleep(PACE))))),
    (retried) => Watches.tally(CoreTesting.outcomesOf(retried), CoreTesting.flakyOf(retried))
  )

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: Nissewaard's calendar for every home", () => {
  it("Nissewaard is still left out", () =>
    assert.isTrue(Arr.some(Registry.registry.excluded, (e) => e.municipality.code === NISSEWAARD.code)))

  it.live("Nissewaard: not due while a home waits for its calendar", () =>
    Effect.gen(function*() {
      const year = Watches.NISSEWAARD_YEAR
      const first = yield* nissewaardSample(NISSEWAARD_HOMES)
      report({ code: NISSEWAARD.code, stratum: `${year} watch`, ...first })
      // About 1 home in 3 waited on 18 December 2026: four without one is luck often enough that a clean four is
      // judged again at 30 fresh homes, on those alone.
      const { counts, recheck, tally } = yield* PublicationWatch.recheckIfDue(first, Watches.homeCounts, nissewaardSample)
      if (recheck) report({ code: NISSEWAARD.code, stratum: `${year} watch`, recheck: true, ...tally })
      const verdict = PublicationWatch.verdict(counts)
      PublicationWatch.report({ watch: `Reinis ${year} for every Nissewaard home`, code: NISSEWAARD.code, counts, verdict })
      assert.strictEqual(
        verdict,
        "notYet",
        PublicationWatch.message(
          verdict,
          counts,
          `no sampled Nissewaard home${recheck ? " in a recheck of fresh homes" : ""} still waits for ${year} at Reinis. ` +
            "Survey it at 30 under the full rule (Nissewaard served locally) before serving it (see .github/live-check.md)",
          recheck ? LiveSample.RECHECK_HOMES : 1
        )
      )
    }).pipe(Effect.provide(nissewaardStack)), timeoutFor(NISSEWAARD_HOMES) + LiveSample.recheckLimit(10_000))
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: Reinis's own answers", () => {
  it.live("a house number that does not exist, and a unit that does not exist, are AddressNotFound", () =>
    Effect.gen(function*() {
      const sampled = yield* LiveSample.someAddress({ code: "1992" }) // Voorne aan Zee
      const c = toCollector(Registry.registry, yield* Reinis)
      // No real address has the number 99999 or the addition ZZ9: Reinis must not answer for either.
      const outcomes = yield* Effect.forEach([{ houseNumber: "99999" }, { houseNumber: sampled.input.houseNumber, addition: "ZZ9" }], (input) =>
        Effect.orDie(Address.toQuery({ postCode: sampled.input.postCode, ...input })).pipe(
          Effect.flatMap(c.findAddresses),
          Effect.map(() => "found"),
          Effect.catch((e) => Effect.succeed(e._tag)),
          Effect.tap(() => Effect.sleep("1 second"))
        ))
      assert.deepStrictEqual(outcomes, ["AddressNotFound", "AddressNotFound"])
    }).pipe(Effect.provide(Layer.merge(sdk, http))), 30_000)
})
