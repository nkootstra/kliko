/**
 * Contract test against the real afvalwijzer: the proof behind the registry,
 * and the canary for upstream drift. Skipped unless `KLIKO_LIVE=1`.
 *
 * Montferland is left out (December 2026): its afvalwijzer lists 2027's
 * paper only through February for most homes. It is asked through the full
 * stack (PDOK locator, the Montferland collector) with its entry promoted to
 * served, so the test proves exactly what serving it would show, and a watch
 * fails with "due" once no sampled home's paper stops by February 2027
 * (see `watches.ts`).
 *
 * Until Montferland's expected publication (`Watches.FULL_FROM`, 25 January
 * 2027), only weekly nights (`KLIKO_LIVE_WEEKLY`) and admission-size runs (30
 * homes) ask the full sample below.
 * The other nights run a lighter watch: each home's 2027 days through the full
 * stack, compared with the month view of March 2027 only, and no app, no other
 * month and no units (about 21 requests a home instead of about 51; see
 * `watchOnly`). Admission still needs the full run at 30 homes.
 *
 * Two oracles, neither through the SDK:
 *
 * - the afvalwijzer's month views (`kalender.aspx`, "Jaaroverzicht"): their
 *   own session per home, their own reading of the form and of each month's
 *   rows, and their own label table, sharing no code with the SDK (which
 *   reads the printable PDF). Every sampled home's days are compared with
 *   them from today through the end of next year;
 * - the Gemeente Montferland app's API (`MONTFERLAND_API_KEY`, read only
 *   here, sent only to the app's host as `authToken`): its list of each
 *   home's next few collections must equal Kliko's days over the same weeks.
 *
 * Addresses, cookies, pages, PDFs and responses are never written down or
 * logged: only counts are, and the names of streams no rule covers.
 *
 * Neither site publishes a rate limit: every request here, the SDK's and
 * PDOK's included, waits two seconds first.
 *
 *   KLIKO_LIVE=1 bun run test
 *   KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=30 bun run test          # more addresses per municipality
 *   KLIKO_LIVE=1 KLIKO_LIVE_REPORT=/tmp/mf.jsonl ...          # counts per municipality, one JSON line each
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Calendar, PickupType, PlainDate, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import { Pdok } from "@kliko/pdok"
import { LiveOutcome, LiveSample, PublicationWatch } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Config from "effect/Config"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import type * as Cookies from "effect/http/Cookies"
import * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientError from "effect/http/HttpClientError"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import { Montferland, MontferlandConfig, Registry, toCollector } from "../src/index.ts"
import * as Watches from "./watches.ts"

/** Every request of this test, PDOK's and the SDK's included, waits two seconds first. */
const http = Layer.effect(
  HttpClient.HttpClient,
  Effect.map(HttpClient.HttpClient, (client) => client.pipe(HttpClient.transformResponse((response) => Effect.andThen(Effect.sleep("2 seconds"), response))))
).pipe(Layer.provide(FetchHttpClient.layer))

/** The SDK's own timeout, plus the two seconds this test waits inside each attempt. */
const sdk = Montferland.layerWith({ requestTimeout: Duration.sum(MontferlandConfig.DEFAULT_REQUEST_TIMEOUT, Duration.seconds(2)) }).pipe(Layer.provide(http))

/** Left out until next year's paper is published in full: sampled as if served. */
const PENDING: ReadonlyArray<string> = ["1955"]

/**
 * Mondays' run (or one asked for), or an admission-size sample (30 homes, `KLIKO_LIVE_SAMPLES=30`): a pending
 * municipality gets the full sample then, also before `Watches.FULL_FROM`.
 */
/** Why the full sample's tests skip on a lighter night. */
const LIGHTER_NIGHT = `the lighter paper watch runs tonight; the full sample on weekly nights and every night from ${Watches.FULL_FROM}`

const FULL_ASKED = process.env["KLIKO_LIVE_WEEKLY"] === "1" || Number(process.env["KLIKO_LIVE_SAMPLES"] ?? "4") >= LiveSample.RECHECK_HOMES

/** Every entry with its pending municipalities served: what serving them would show. */
const candidates = Effect.map(Effect.service(Montferland), (api) =>
  Arr.map(Registry.entries, (entry) => {
    const pending = Arr.filter(entry.excluded, (x) => Arr.contains(PENDING, x.municipality.code))
    return toCollector({
      ...entry,
      served: [...entry.served, ...Arr.map(pending, (x) => x.municipality)],
      excluded: Arr.filter(entry.excluded, (x) => !Arr.contains(PENDING, x.municipality.code))
    }, api)
  }))

/** The full stack: PDOK routes, the Montferland collector (pending municipality promoted) answers. */
const stack = Calendar.layer(candidates).pipe(
  Layer.provide(ResponseCache.layerNone),
  Layer.provide(Pdok.layer().pipe(Layer.provide(http))),
  Layer.provideMerge(sdk),
  Layer.provideMerge(http)
)

/** What happened to one address, as a tag: errors are reduced to their tag, so a failure never prints the address. */
type Outcome =
  | "nextYear" // resolved; pickups past the reach (see `CoreTesting.reach`)
  | "thisYearOnly" // resolved; pickups, but none next year
  | "noDays" // resolved; the printable calendar lists no day in any year asked for
  | "elsewhere" // resolved at another collector
  | "missed" // not found; the afvalwijzer refuses it too
  | "oracleFindsKlikoMisses" // not found in Kliko, but the afvalwijzer signs it in
  | `failed:${string}` // anything else, by error tag, twice in a row
  | `flaky:${string}` // failed once, then answered: reported, not failing

/** Stream names no rule maps, seen and accepted as "check with your collector". None so far. */
const KNOWN_UNMAPPED: ReadonlyArray<string> = []

/** The afvalwijzer's labels as Kliko names them: the oracle's own table, not the SDK's. */
const ORACLE_KEYS: Readonly<Record<string, string>> = { Restafval: "GREY", "GFT afval": "GREEN", Papier: "PAPER", PMD: "PACKAGES" }

/** The app API's fraction numbers as Kliko names them: its own description (1 black, 2 green, 3 blue, 10 orange). */
const APP_KEYS: Readonly<Record<string, string>> = { "1": "GREY", "2": "GREEN", "3": "PAPER", "10": "PACKAGES" }

const MONTHS = ["januari", "februari", "maart", "april", "mei", "juni", "juli", "augustus", "september", "oktober", "november", "december"]
const WEEKDAYS = ["maandag", "dinsdag", "woensdag", "donderdag", "vrijdag", "zaterdag", "zondag"]

const SITE = "https://montferland.afvalwijzer.net"
const APP = "https://montferlandapp-api-prod.azurewebsites.net"
const USER_AGENT = "kliko-montferland-live-test (+https://github.com/nkootstra/kliko)"
const REFUSAL = "Postcode of huisnummer incorrect !"

/** An oracle could not read its source: says what, never the response. */
class OracleError extends Schema.TaggedError<OracleError>()("OracleError", { what: Schema.String }) {}

const unescape = (text: string) =>
  text.replace(/&#39;/g, "'").replace(/&quot;/g, "\"").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")

/** The page's hidden form fields (view state and friends), unescaped. */
const hiddenFields = (page: string): Record<string, string> =>
  Object.fromEntries(Arr.map(Arr.fromIterable(page.matchAll(/<input type="hidden" name="([^"]+)" id="[^"]*" value="([^"]*)"/g)), (m) => [m[1] ?? "", unescape(m[2] ?? "")]))

/** A client of the test's own: its own cookie jar, no redirects followed, no tracing. */
const ownClient = Effect.gen(function*() {
  const jar = yield* Ref.make<ReadonlyArray<Cookies.Cookie>>([])
  return (yield* HttpClient.HttpClient).pipe(
    HttpClient.withCookiesRef(jar),
    HttpClient.mapRequest(HttpClientRequest.setHeaders({ "User-Agent": USER_AGENT })),
    HttpClient.transformResponse(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" })),
    HttpClient.transformResponse(Effect.provideService(HttpClient.TracerDisabledWhen, () => true))
  )
})

/**
 * The month-view oracle: the afvalwijzer's days for an address as `date|type`
 * in the given months, or `null` when the site refuses the address in its own
 * words. Its own session; the letter and addition go in the form's addition
 * field together, as a person would type them.
 */
const siteDays = (input: LiveSample.Sampled["input"], months: ReadonlyArray<{ readonly year: number; readonly month: number }>) =>
  Effect.gen(function*() {
    const client = yield* ownClient
    const text = (request: HttpClientRequest.HttpClientRequest): Effect.Effect<string, HttpClientError.HttpClientError | OracleError> =>
      Effect.flatMap(client.execute(request), (response): Effect.Effect<string, HttpClientError.HttpClientError | OracleError> =>
        response.status === 200 ? response.text : Effect.fail(new OracleError({ what: `HTTP ${response.status}` })))
    /** A postback: the site answers with a redirect to the same page, which then shows the choice. */
    const postBack = (page: string, target: string) =>
      Effect.gen(function*() {
        const posted = yield* client.execute(HttpClientRequest.post(`${SITE}/kalender.aspx`).pipe(
          HttpClientRequest.bodyUrlParams({ ...hiddenFields(page), __EVENTTARGET: target, __EVENTARGUMENT: "" })
        ))
        if (posted.status !== 302 || posted.headers["location"] !== "/kalender.aspx") {
          return yield* new OracleError({ what: `a postback answered ${posted.status}` })
        }
        return yield* text(HttpClientRequest.get(`${SITE}/kalender.aspx`))
      })
    const opened = yield* client.execute(HttpClientRequest.get(`${SITE}/aanmelden.aspx`))
    if (opened.status !== 302 || opened.headers["location"] !== "/aanmelden.aspx") {
      return yield* new OracleError({ what: `the form first answered ${opened.status}` })
    }
    const form = yield* text(HttpClientRequest.get(`${SITE}/aanmelden.aspx`))
    const signedIn = yield* client.execute(HttpClientRequest.post(`${SITE}/aanmelden.aspx`).pipe(
      HttpClientRequest.bodyUrlParams({
        ...hiddenFields(form),
        "ctl00$content$adr_postcode": input.postCode.replace(/\s/g, ""),
        "ctl00$content$adr_huisnr": String(input.houseNumber),
        "ctl00$content$adr_toevoeging": `${input.houseLetter}${input.addition}`,
        "ctl00$content$BtnLogin": "Verder"
      })
    ))
    if (signedIn.status === 200) {
      return (yield* signedIn.text).includes(REFUSAL) ? null : yield* new OracleError({ what: "the form answered without its refusal" })
    }
    if (signedIn.status !== 302 || signedIn.headers["location"] !== "/introductie.aspx") {
      return yield* new OracleError({ what: `sign-in answered ${signedIn.status}` })
    }
    const days: Array<string> = []
    const current = yield* Ref.make(yield* text(HttpClientRequest.get(`${SITE}/kalender.aspx`)))
    const selected = yield* Ref.make(0)
    yield* Effect.forEach(months, ({ year, month }) =>
      Effect.gen(function*() {
        if ((yield* Ref.get(selected)) !== year) {
          const page = yield* Ref.get(current)
          const button = Arr.findFirst(Arr.fromIterable(page.matchAll(/__doPostBack\(&#39;(ctl00\$content\$bt\d+)&#39;,&#39;&#39;\)">(\d{4})</g)), (m) => m[2] === String(year))
          if (Option.isNone(button)) return yield* new OracleError({ what: `no tab for ${year}` })
          yield* Ref.set(current, yield* postBack(page, button.value[1] ?? ""))
          yield* Ref.set(selected, year)
        }
        const inMonth = yield* postBack(yield* Ref.get(current), `ctl00$content$MndSelectie$mnd_${month}`)
        yield* Ref.set(current, inMonth)
        const heading = /Inzamelschema ([a-zA-Z]+) (\d{4})/.exec(inMonth)
        if (heading === null || heading[1]?.toLowerCase() !== MONTHS[month - 1] || heading[2] !== String(year)) {
          return yield* new OracleError({ what: "the month view shows another month" })
        }
        // A day reads "Maandag 4 januari", with the year after it outside the current year ("… 2027").
        const datum = Arr.fromIterable(inMonth.matchAll(/<div class='datum'>/g)).length
        const rows = Arr.fromIterable(inMonth.matchAll(/<div class='datum'>([A-Za-z]+) (\d{1,2}) ([a-z]+)(?: (\d{4}))?<\/div><div class='fractie'>([^<]*)<\/div>/g))
        if (rows.length !== datum) return yield* new OracleError({ what: "a day in the month view is not read" })
        for (const row of rows) {
          if (row[3] !== MONTHS[month - 1] || (row[4] !== undefined && row[4] !== String(year))) {
            return yield* new OracleError({ what: "a row is filed under another month" })
          }
          const date = `${year}-${String(month).padStart(2, "0")}-${(row[2] ?? "").padStart(2, "0")}`
          const weekday = WEEKDAYS[PlainDate.isoWeekday(PlainDate.PlainDate.make(date)) - 1]
          if ((row[1] ?? "").toLowerCase() !== weekday) return yield* new OracleError({ what: "a row's weekday is not its date's" })
          const label = row[5] ?? ""
          days.push(`${date}|${ORACLE_KEYS[label] ?? label}`)
        }
      }), { discard: true })
    return Arr.dedupe(days)
  }).pipe(Effect.catchTags({
    HttpClientError: (e) => Effect.fail(new OracleError({ what: `request ${e.reason._tag}` }))
  }))

/** The app's key, read only here: never printed. */
const appKey = Config.option(Config.Redacted("MONTFERLAND_API_KEY")).pipe(
  Config.map((value) => Option.filter(value, (key) => Redacted.value(key).trim().length > 0))
)

const AppAnswer = Schema.Struct({
  errorCode: Schema.Number,
  collections: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.Struct({ collectionDate: Schema.String, fraction: Schema.Number }))))
})

/** The app oracle: its next few collections for an address as `date|type`, or `null` when it lists none. */
const appDays = (input: LiveSample.Sampled["input"]) =>
  Effect.gen(function*() {
    const key = yield* Effect.orDie(Effect.gen(function*() {
      return yield* appKey
    }))
    if (Option.isNone(key)) return yield* new OracleError({ what: "MONTFERLAND_API_KEY is not set" })
    const client = yield* ownClient
    const path = [input.postCode.replace(/\s/g, ""), String(input.houseNumber), `${input.houseLetter}${input.addition}`].map(encodeURIComponent).join("/")
    const response = yield* client.execute(HttpClientRequest.get(`${APP}/api/v1/Garbage/${path}`).pipe(
      HttpClientRequest.setHeaders({ Accept: "application/json", authToken: Redacted.value(key.value) })
    ))
    if (response.status !== 200) return yield* new OracleError({ what: `app HTTP ${response.status}` })
    const body = yield* Schema.decodeUnknownEffect(AppAnswer)(yield* response.json).pipe(Effect.mapError(() => new OracleError({ what: "app: unreadable" })))
    if (body.errorCode === 2002) return null
    if (body.errorCode !== 0) return yield* new OracleError({ what: `app errorCode ${body.errorCode}` })
    const days = Arr.map(body.collections ?? [], (c) => `${c.collectionDate.slice(0, 10)}|${APP_KEYS[String(c.fraction)] ?? `fraction ${c.fraction}`}`)
    return days.length === 0 ? null : days
  }).pipe(Effect.catchTags({
    HttpClientError: (e) => Effect.fail(new OracleError({ what: `app request ${e.reason._tag}` }))
  }))

/** The months from one day's through another's, inclusive. */
const monthsBetween = (from: PlainDate.PlainDate, to: PlainDate.PlainDate) => {
  const a = PlainDate.toParts(from)
  const b = PlainDate.toParts(to)
  const count = (b.year - a.year) * 12 + (b.month - a.month) + 1
  return Arr.makeBy(Math.max(1, count), (i) => ({ year: a.year + Math.floor((a.month - 1 + i) / 12), month: ((a.month - 1 + i) % 12) + 1 }))
}

interface Tallies {
  readonly seen: Array<string>
  readonly fidelity: Array<string>
  readonly app: Array<string>
  readonly paper: Array<Watches.Paper>
  /** Homes Kliko lists no day for, while the afvalwijzer lists some. */
  readonly noDaysSiteHas: Array<"yes">
  /** For each home: the kerbside types that stop while another goes on (`CoreTesting.stoppedTypes`). */
  readonly stopped: Array<ReadonlyArray<string>>
}

const classify = (collectorId: string, sampled: LiveSample.Sampled, tallies: Tallies) =>
  Effect.gen(function*() {
    const calendar = yield* Calendar.Calendar
    const today = yield* PlainDate.today()
    const nextYear = PlainDate.toParts(today).year + 1
    const end = PlainDate.lastOfYear(nextYear)
    const resolved = yield* Effect.result(calendar.resolve(sampled.input))
    if (resolved._tag === "Failure") {
      const error = resolved.failure
      if (error._tag !== "AddressNotFound" && error._tag !== "AmbiguousAddress") return yield* Effect.fail(error)
      const site = yield* siteDays(sampled.input, [])
      return (site === null ? "missed" : "oracleFindsKlikoMisses") satisfies Outcome
    }
    const at = resolved.success
    if (at.collector.id !== collectorId) return "elsewhere" satisfies Outcome
    // From 1 January of the paper year while it runs (Watches.readFrom), so paper that stopped in February is still seen.
    const listed = yield* Effect.result(calendar.pickups(at, { from: Watches.readFrom(today), to: end }))
    if (listed._tag === "Failure") {
      const error = listed.failure
      // Our own fixed wording (Client.toUnavailable): no day is published for the address.
      if (error._tag !== "CollectorUnavailable" || error.reason !== "notPublished") return yield* Effect.fail(error)
      const site = yield* siteDays(sampled.input, monthsBetween(today, end))
      if (site !== null && Arr.some(site, (d) => d.slice(0, 10) >= today)) tallies.noDaysSiteHas.push("yes")
      return "noDays" satisfies Outcome
    }
    // Every comparison is from today; only the paper watch reads the days before it.
    const read = Arr.dedupe(Arr.map(listed.success, (p) => `${p.date}|${PickupType.key(p.type)}`))
    const pickups = Arr.filter(listed.success, (p) => p.date >= today)
    const shown = Arr.filter(read, (d) => d.slice(0, 10) >= today)
    const site = yield* siteDays(sampled.input, monthsBetween(today, end))
    if (site === null) return yield* new OracleError({ what: "the month views refuse an address Kliko found" })
    tallies.fidelity.push(CoreTesting.compareDays(Arr.filter(site, (d) => d.slice(0, 10) >= today && d.slice(0, 10) <= end), shown))
    const app = yield* appDays(sampled.input)
    if (app === null) tallies.app.push("none")
    else {
      const last = Arr.reduce(app, "", (a, d) => (d.slice(0, 10) > a ? d.slice(0, 10) : a))
      const listed = Arr.filter(app, (d) => d.slice(0, 10) >= today)
      const within = Arr.filter(shown, (d) => d.slice(0, 10) <= last)
      const verdict = CoreTesting.compareDays(listed, within)
      // Which days differ, as days from today and the stream: never a date or an address.
      const offset = (d: string) => `${PlainDate.daysBetween(today, PlainDate.PlainDate.make(d.slice(0, 10)))}d ${d.slice(11)}`
      tallies.app.push(verdict === "same" ? verdict : `${verdict} (app only: ${Arr.map(Arr.difference(listed, within), offset).join(", ")}; Kliko only: ${Arr.map(Arr.difference(within, listed), offset).join(", ")}; the app's last day: ${PlainDate.daysBetween(today, PlainDate.PlainDate.make(last))}d)`)
    }
    tallies.paper.push(Watches.judge(Arr.map(Arr.filter(read, (d) => d.endsWith("|PAPER")), (d) => d.slice(0, 10))))
    tallies.seen.push(...Arr.map(Arr.filter(pickups, (p) => PickupType.PickupType.guards.Unknown(p.type)), (p) => PickupType.key(p.type)))
    // As every other live test: past the reach (31 January in December, two weeks out the rest of the year), never
    // "in the calendar year after today's", which in January would ask for a year nobody has published yet.
    const reach = CoreTesting.reach(today, CoreTesting.windowAt(calendar.collectors, at))
    tallies.stopped.push(CoreTesting.stoppedTypes(pickups, today, CoreTesting.windowAt(calendar.collectors, at)))
    return (Arr.some(pickups, (p) => p.date > reach) ? "nextYear" : "thisYearOnly") satisfies Outcome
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

/** Asks about `samples` random addresses in an area, one at a time; returns counts only. */
const sample = (collectorId: string, area: LiveSample.Area, samples: number) =>
  Effect.gen(function*() {
    const tallies: Tallies = { seen: [], fidelity: [], app: [], paper: [], noDaysSiteHas: [], stopped: [] }
    const sampled = yield* LiveSample.randomAddresses(area, samples)
    const outcomes = yield* Effect.forEach(sampled, (s) => CoreTesting.retryFailedOnce(classify(collectorId, s, tallies)))
    return {
      tried: outcomes.length,
      withSuffix: Arr.filter(sampled, (x) => x.hasSuffix).length,
      nextYear: count(outcomes, "nextYear"),
      thisYearOnly: count(outcomes, "thisYearOnly"),
      stoppedTypes: CoreTesting.countStopped(tallies.stopped),
      noDays: count(outcomes, "noDays"),
      noDaysSiteHas: tallies.noDaysSiteHas.length,
      elsewhere: count(outcomes, "elsewhere"),
      missed: count(outcomes, "missed"),
      oracleFindsKlikoMisses: count(outcomes, "oracleFindsKlikoMisses"),
      failed: Arr.filter(outcomes, (o) => o.startsWith("failed:")),
      flaky: Arr.filter(outcomes, (o) => o.startsWith("flaky:")),
      unknownTypes: Arr.dedupe(tallies.seen),
      sameDaysAsAfvalwijzer: Arr.filter(tallies.fidelity, (f) => f === "same").length,
      differentDays: Arr.filter(tallies.fidelity, (f) => f !== "same"),
      sameDaysAsApp: Arr.filter(tallies.app, (f) => f === "same").length,
      appListsNone: Arr.filter(tallies.app, (f) => f === "none").length,
      appDiffers: Arr.filter(tallies.app, (f) => f !== "same" && f !== "none"),
      paperFull: Arr.filter(tallies.paper, (p) => p === "full").length,
      paperShort: Arr.filter(tallies.paper, (p) => p === "short").length,
      paperNone: Arr.filter(tallies.paper, (p) => p === "none").length,
      /** Each judged home's paper next year, for the watch: labels, never an address. */
      paper: tallies.paper
    }
  })

/**
 * The paper watch's recheck: each fresh home's paper in 2027 (`Watches.PAPER_YEAR`), through the full stack (PDOK, Kliko's
 * collector) and nothing else. No oracle is asked, so 30 homes take about nine requests each, not
 * forty-five: the month views and the app are the nightly sample's job, not the recheck's. Counts only.
 */
const paperOnly = (collectorId: string, area: LiveSample.Area, samples: number) =>
  Effect.gen(function*() {
    const calendar = yield* Calendar.Calendar
    const sampled = yield* LiveSample.randomAddresses(area, samples)
    const judged = yield* Effect.forEach(sampled, (s) =>
      Effect.gen(function*() {
        const at = yield* calendar.resolve(s.input)
        if (at.collector.id !== collectorId) return "failed:elsewhere"
        const pickups = yield* calendar.pickups(at, { from: PlainDate.firstOfYear(Watches.PAPER_YEAR), to: PlainDate.lastOfYear(Watches.PAPER_YEAR) })
        return Watches.judge(Arr.map(Arr.filter(pickups, (p) => PickupType.key(p.type) === "PAPER"), (p) => p.date))
      }).pipe(
        Effect.catch((error): Effect.Effect<string> =>
          Effect.succeed(
            error._tag === "AddressNotFound" || error._tag === "AmbiguousAddress"
              ? "missed"
              // Our own fixed wording (Client.toUnavailable): a known address with no day is not judged.
              : error._tag === "CollectorUnavailable" && error.reason === "notPublished"
              ? "none"
              : error._tag === "CollectorUnavailable"
              ? LiveOutcome.failed(error)
              : `failed:${error._tag}`
          ))
      ))
    const paper = Arr.filter(judged, (j): j is Watches.Paper => j === "full" || j === "short" || j === "none")
    return {
      tried: judged.length,
      missed: Arr.filter(judged, (j) => j === "missed").length,
      paper,
      failed: Arr.filter(judged, (j) => j.startsWith("failed:")),
      paperFull: Arr.filter(paper, (p) => p === "full").length,
      paperShort: Arr.filter(paper, (p) => p === "short").length,
      paperNone: Arr.filter(paper, (p) => p === "none").length
    }
  })

/** One home on a lighter night: its paper in 2027, or what kept it from being judged. */
type Watched =
  | Watches.Paper
  | "elsewhere"
  | "missed" // not found; the afvalwijzer refuses it too
  | "oracleFindsKlikoMisses"
  | "noDaysSiteHas" // Kliko lists no day in 2027, the month view lists some in March
  | `differs:${string}` // Kliko's days in March 2027 are not the month view's
  | `failed:${string}`
  | `flaky:${string}`

/**
 * The lighter nightly watch before Montferland's expected publication (`Watches.fullSampleOn`). Each home's 2027
 * goes through the full stack (PDOK, Kliko's collector), as the recheck reads it, and is compared with the
 * afvalwijzer's month view of March 2027 (`Watches.CHECK_MONTH`), every stream. An address Kliko does not find is
 * checked on the site's form, as the full sample does. That is about 21 requests a home: two PDOK draws, the
 * locator, Kliko's find (4) and its 2027 calendar (6), and the month view (8). The full sample takes about 51: the
 * same, plus the 2026 calendar (3), twelve more month views (24, and 2 for the 2026 tab) and the app (1). The March
 * comparison is what keeps the watch honest. If Kliko stopped reading the printable calendar after February, every
 * home would stay "short" and the watch "not yet". The month view then shows days in March that Kliko lacks, and the
 * night fails. Counts only.
 */
const watchOnly = (collectorId: string, area: LiveSample.Area, samples: number) =>
  Effect.gen(function*() {
    const calendar = yield* Calendar.Calendar
    const today = yield* PlainDate.today()
    const sampled = yield* LiveSample.randomAddresses(area, samples)
    const seen: Array<string> = []
    const nextYear: Array<"yes"> = []
    const judgeOne = (s: LiveSample.Sampled) =>
      Effect.gen(function*() {
        const resolved = yield* Effect.result(calendar.resolve(s.input))
        if (resolved._tag === "Failure") {
          const error = resolved.failure
          if (error._tag !== "AddressNotFound" && error._tag !== "AmbiguousAddress") return yield* Effect.fail(error)
          return ((yield* siteDays(s.input, [])) === null ? "missed" : "oracleFindsKlikoMisses") satisfies Watched
        }
        const at = resolved.success
        if (at.collector.id !== collectorId) return "elsewhere" satisfies Watched
        const listed = yield* Effect.result(calendar.pickups(at, { from: PlainDate.firstOfYear(Watches.PAPER_YEAR), to: PlainDate.lastOfYear(Watches.PAPER_YEAR) }))
        const site = yield* siteDays(s.input, [Watches.CHECK_MONTH])
        if (site === null) return yield* new OracleError({ what: "the month views refuse an address Kliko found" })
        if (listed._tag === "Failure") {
          const error = listed.failure
          // Our own fixed wording (Client.toUnavailable): no day is published for the address.
          if (error._tag !== "CollectorUnavailable" || error.reason !== "notPublished") return yield* Effect.fail(error)
          return (site.length > 0 ? "noDaysSiteHas" : "none") satisfies Watched
        }
        const days = Arr.dedupe(Arr.map(listed.success, (p) => `${p.date}|${PickupType.key(p.type)}`))
        const march = CoreTesting.compareDays(site, Watches.inCheckMonth(days))
        if (march !== "same") return `differs:${march}` satisfies Watched
        seen.push(...Arr.map(Arr.filter(listed.success, (p) => p.date >= today && PickupType.PickupType.guards.Unknown(p.type)), (p) => PickupType.key(p.type)))
        const reach = CoreTesting.reach(today, CoreTesting.windowAt(calendar.collectors, at))
        if (Arr.some(listed.success, (p) => p.date > reach)) nextYear.push("yes")
        return Watches.judge(Arr.map(Arr.filter(days, (d) => d.endsWith("|PAPER")), (d) => d.slice(0, 10))) satisfies Watched
      }).pipe(
        Effect.catch((error): Effect.Effect<Watched> =>
          Effect.succeed(
            // Our own fixed wording, never response content: safe to count.
            error._tag === "CollectorUnavailable"
              ? LiveOutcome.failed(error) satisfies Watched
              : error._tag === "OracleError"
              ? `failed:oracle ${error.what}` satisfies Watched
              : `failed:${error._tag}` satisfies Watched
          ))
      )
    const judged = yield* Effect.forEach(sampled, (s) => CoreTesting.retryFailedOnce(judgeOne(s)))
    const paper = Arr.filter(judged, (j): j is Watches.Paper => j === "full" || j === "short" || j === "none")
    return {
      tried: judged.length,
      withSuffix: Arr.filter(sampled, (x) => x.hasSuffix).length,
      nextYear: nextYear.length,
      missed: Arr.filter(judged, (j) => j === "missed").length,
      oracleFindsKlikoMisses: Arr.filter(judged, (j) => j === "oracleFindsKlikoMisses").length,
      noDaysSiteHas: Arr.filter(judged, (j) => j === "noDaysSiteHas").length,
      elsewhere: Arr.filter(judged, (j) => j === "elsewhere").length,
      failed: Arr.filter(judged, (j) => j.startsWith("failed:")),
      flaky: Arr.filter(judged, (j) => j.startsWith("flaky:")),
      unknownTypes: Arr.dedupe(seen),
      sameDaysInCheckMonth: Arr.filter(judged, (j) => j === "full" || j === "short" || j === "none").length,
      differentDays: Arr.filter(judged, (j) => j.startsWith("differs:")),
      paper,
      paperFull: Arr.filter(paper, (p) => p === "full").length,
      paperShort: Arr.filter(paper, (p) => p === "short").length,
      paperNone: Arr.filter(paper, (p) => p === "none").length
    }
  })

/** What every lighter night must show: nothing failed, the month view's days in March 2027 exactly, nothing elsewhere. */
const watchFaithful = (tally: Effect.Success<ReturnType<typeof watchOnly>>) => {
  assert.deepStrictEqual(tally.failed, [], "no lookup failed")
  assert.deepStrictEqual(tally.differentDays, [], `Kliko shows exactly the afvalwijzer's days and streams in the month view of ${Watches.CHECK_MONTH.year}-0${Watches.CHECK_MONTH.month}`)
  assert.strictEqual(tally.elsewhere, 0, "no address resolves at another collector")
  assert.strictEqual(tally.oracleFindsKlikoMisses, 0, "no address the afvalwijzer signs in is 'not found' in Kliko")
  assert.strictEqual(tally.noDaysSiteHas, 0, "no address Kliko lists no day for has days on the afvalwijzer")
  assert.deepStrictEqual(Arr.difference(tally.unknownTypes, KNOWN_UNMAPPED), [], "every name the afvalwijzer prints is mapped or known")
}

/** About 45 requests per home at two seconds apart, and room for one retry. */
const timeoutFor = (samples: number) => 300_000 + samples * 200_000
const SAMPLES = Number(process.env["KLIKO_LIVE_SAMPLES"] ?? "4")
/** The paper-only recheck: 30 homes at about nine paced requests (20 s) each, PDOK's draws, and room for slow PDFs. */
const RECHECK_LIMIT = 30 * 40_000

/** Counts only: one JSON line per municipality and stratum, for VERIFICATION.md and the nightly summary. */
const report = (line: Record<string, unknown>) => LiveSample.report({ entry: "montferland", ...line })

type Tally = Effect.Success<ReturnType<typeof sample>>

/**
 * Before Montferland is served, these need the owner: about 1 in 6 real homes are refused by the afvalwijzer
 * (its own address list), so they would be "not found". The owner either decides `unlisted` (a real address,
 * confirmed through PDOK, answered as not listed) or accepts "not found" for them.
 */
const BEFORE_SERVING = "Before serving: explain every home where the app and the afvalwijzer disagree, and have the owner decide " +
  "how refused real addresses are answered (`unlisted`, confirmed through PDOK, or accepted as \"not found\")."

/** Refused real homes a served municipality may have: none, unless the owner decides otherwise. */
const MAX_MISSED = 0

/**
 * What every sample must show: nothing failed, the afvalwijzer's days exactly, nothing elsewhere, every
 * name known. The app's days too once served; while pending, a disagreement with the app is counted and
 * blocks admission (the watch's message), but does not fail the nightly check.
 */
const faithful = (tally: Tally, pending: boolean) => {
  assert.deepStrictEqual(tally.failed, [], "no lookup failed")
  assert.deepStrictEqual(tally.differentDays, [], "Kliko shows exactly the afvalwijzer's days and streams, from today through the end of next year")
  if (!pending) assert.deepStrictEqual(tally.appDiffers, [], "Kliko shows exactly the app's days and streams over the weeks the app lists")
  assert.strictEqual(tally.elsewhere, 0, "no address resolves at another collector")
  assert.strictEqual(tally.oracleFindsKlikoMisses, 0, "no address the afvalwijzer signs in is 'not found' in Kliko")
  assert.strictEqual(tally.noDaysSiteHas, 0, "no address Kliko lists no day for has days on the afvalwijzer")
  // An unmapped name is "check with your collector": a new one must be looked at, not passed quietly.
  assert.deepStrictEqual(Arr.difference(tally.unknownTypes, KNOWN_UNMAPPED), [], "every name the afvalwijzer prints is mapped or known")
}

const listed = Arr.flatMap(Registry.entries, (entry) => [
  ...Arr.map(entry.served, (municipality) => ({ collector: entry.id, municipality, pending: false })),
  ...Arr.map(Arr.filter(entry.excluded, (x) => Arr.contains(PENDING, x.municipality.code)), (x) => ({
    collector: entry.id,
    municipality: x.municipality,
    pending: true
  }))
])

/**
 * The paper watch on a pending municipality's first sample (the full one or the lighter one): "due" only when 30
 * fresh homes agree, read through the SDK alone (the oracles already ran on the first sample).
 */
const paperWatch = (
  collector: string,
  municipality: { readonly code: string; readonly name: string },
  first: { readonly tried: number; readonly missed: number; readonly paper: ReadonlyArray<Watches.Paper>; readonly failed: ReadonlyArray<string> },
  appNote: string
) =>
  Effect.gen(function*() {
    const watch = `${municipality.name} paper next year`
    const sampled = Watches.reach({ paper: first.paper, failed: first.failed })
    // A small nightly sample can miss the homes still short: "due" only when 30 fresh homes say so too.
    const recheck = PublicationWatch.verdict(sampled) === "due" && first.tried < LiveSample.RECHECK_HOMES
      ? yield* Effect.map(paperOnly(collector, { code: municipality.code }, LiveSample.RECHECK_HOMES), (more) => {
        report({ code: municipality.code, pending: true, recheck: true, ...more, paper: undefined })
        return Option.some(more)
      })
      : Option.none()
    const judged = Option.getOrElse(recheck, () => first)
    const watched = Option.isSome(recheck) ? Watches.reach({ paper: judged.paper, failed: judged.failed }, Watches.RECHECK_MIN_FULL) : sampled
    const verdict = PublicationWatch.verdict(watched)
    PublicationWatch.report({ watch, code: municipality.code, counts: watched, verdict })
    assert.strictEqual(
      verdict,
      "notYet",
      PublicationWatch.message(
        verdict,
        watched,
        `no sampled home's paper stops by February ${Watches.PAPER_YEAR} (${Option.isSome(recheck) ? "rechecked at 30 fresh homes" : "at 30 homes or more"}). ` +
          `${appNote}, and ${judged.missed} of ${judged.tried} real homes were refused. ` +
          `${BEFORE_SERVING} Then prove ${municipality.name} at 30 samples and serve it (see .github/live-check.md)`
      )
    )
  })

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: every served or pending municipality", () => {
  it.live.each(listed)("$collector: $municipality.name", ({ collector, municipality, pending }, ctx) =>
    Effect.gen(function*() {
      if (pending && !Watches.fullSampleOn(yield* PlainDate.today(), FULL_ASKED)) {
        // A lighter night: the full sample is skipped (never a pass), so a check it failed stays open, not rechecked.
        return yield* Effect.sync(() => ctx.skip(LIGHTER_NIGHT))
      }
      const tally = yield* sample(collector, { code: municipality.code }, yield* LiveSample.samplesWanted)
      report({ code: municipality.code, pending, ...tally, appDiffersCount: tally.appDiffers.length, paper: undefined })
      faithful(tally, pending)
      if (pending) {
        yield* paperWatch(collector, municipality, tally, `${tally.appDiffers.length} homes where the app and the afvalwijzer disagree must be explained first`)
      } else {
        assert.isAtMost(tally.missed, MAX_MISSED, "no real home is refused by the afvalwijzer, unless the owner decides otherwise")
        assert.strictEqual(tally.thisYearOnly, 0, "no address has pickups this year but none next year")
        assert.strictEqual(tally.noDays, 0, "every resolved address has days listed")
        assert.strictEqual(tally.paperShort, 0, `no address's paper stops by February ${Watches.PAPER_YEAR}`)
        assert.isAbove(tally.nextYear, 0, "random addresses here resolve with next year's pickups")
      }
    }).pipe(Effect.provide(stack)), timeoutFor(SAMPLES) + RECHECK_LIMIT)
})

/**
 * The lighter watch, a test of its own so its pass never closes a check the full sample failed (the summary keys a
 * check by its test's name). It runs on the nights the full sample does not, and is skipped on the others.
 */
describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: the lighter paper watch before the expected publication", () => {
  it.live.each(Arr.filter(listed, (x) => x.pending))("$collector: $municipality.name, lighter paper watch", ({ collector, municipality }, ctx) =>
    Effect.gen(function*() {
      if (Watches.fullSampleOn(yield* PlainDate.today(), FULL_ASKED)) {
        return yield* Effect.sync(() => ctx.skip("the full sample runs tonight, with the watch"))
      }
      const light = yield* watchOnly(collector, { code: municipality.code }, yield* LiveSample.samplesWanted)
      report({ code: municipality.code, pending: true, stratum: "paper watch", ...light, paper: undefined })
      watchFaithful(light)
      yield* paperWatch(collector, municipality, light, `The app was not asked tonight (it is on weekly nights and from ${Watches.FULL_FROM})`)
    }).pipe(Effect.provide(stack)), timeoutFor(SAMPLES) + RECHECK_LIMIT)
})

/** Units with a letter or addition: the site takes some, by its own address list. */
describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: units with a letter or addition", () => {
  it.live.each(listed)("$collector: $municipality.name, units", ({ collector, municipality, pending }, ctx) =>
    Effect.gen(function*() {
      if (pending && !Watches.fullSampleOn(yield* PlainDate.today(), FULL_ASKED)) {
        // Units decide nothing for the paper watch: a pending municipality's are sampled with the full sample only.
        report({ code: municipality.code, stratum: "units", skipped: `pending: units are sampled on weekly nights, and every night from ${Watches.FULL_FROM}` })
        return yield* Effect.sync(() => ctx.skip(LIGHTER_NIGHT))
      }
      const area = { code: municipality.code, filter: "(huisletter:[* TO *] OR huisnummertoevoeging:[* TO *])" }
      const tally = yield* sample(collector, area, yield* LiveSample.samplesWanted)
      report({ code: municipality.code, stratum: "units", ...tally, appDiffersCount: tally.appDiffers.length, paper: undefined })
      faithful(tally, pending)
      if (!pending) assert.isAtMost(tally.missed, MAX_MISSED, "no real unit is refused by the afvalwijzer, unless the owner decides otherwise")
    }).pipe(Effect.provide(stack)), timeoutFor(SAMPLES))
})

/** What the SDK makes of an address: refused, known with no day, or a calendar. */
const sdkAnswer = (input: LiveSample.Sampled["input"]) =>
  Effect.gen(function*() {
    const api = yield* Montferland
    const query = yield* Effect.orDie(Address.toQuery({
      postCode: input.postCode,
      houseNumber: String(input.houseNumber),
      ...(input.houseLetter === "" ? {} : { houseLetter: input.houseLetter }),
      ...(input.addition === "" ? {} : { addition: input.addition })
    }))
    const today = yield* PlainDate.today()
    const found = yield* api.findAddresses(query)
    const days = yield* api.calendar({ addressId: found.id, from: today, to: PlainDate.lastOfYear(PlainDate.toParts(today).year + 1) })
    return days.length === 0 ? "known, nothing in range" : "calendar"
  }).pipe(Effect.catchTags({
    AddressNotFound: () => Effect.succeed("refused"),
    NotPublished: () => Effect.succeed("known, no day")
  }))

/**
 * Neighbours: Zevenaar (the same collector, Reinigingsdienst De Liemers; the site knows its addresses, and Kliko
 * serves it through MijnAfvalwijzer), Doetinchem, Oude IJsselstreek.
 */
const NEIGHBOURS = [{ code: "0299", name: "Zevenaar" }, { code: "0222", name: "Doetinchem" }, { code: "1509", name: "Oude IJsselstreek" }]

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: neighbours have no calendar on Montferland's afvalwijzer", () => {
  it.live.each(NEIGHBOURS)("$name is not Montferland's", ({ code, name }) =>
    Effect.gen(function*() {
      const outcomes = yield* Effect.forEach(Arr.makeBy(4, () => code), (c) =>
        LiveSample.someAddress({ code: c }).pipe(
          Effect.flatMap((s) => sdkAnswer(s.input)),
          // PDOK refusing a draw (403, 429) fails the test as itself: never counted as a neighbour's answer.
          Effect.catchIf((error) => !LiveSample.isRefused(error), (error) => Effect.succeed(`failed:${error._tag}`))
        ))
      report({
        code,
        stratum: "neighbour",
        refused: Arr.filter(outcomes, (o) => o === "refused").length,
        knownNoDay: Arr.filter(outcomes, (o) => o === "known, no day").length,
        tried: outcomes.length
      })
      assert.isFalse(Arr.contains(outcomes, "calendar"), `due: Montferland's afvalwijzer now lists collections in ${name}. Look at serving it (see VERIFICATION.md)`)
      assert.deepStrictEqual(Arr.filter(outcomes, (o) => o.startsWith("failed:")), [], "the afvalwijzer answers")
    }).pipe(Effect.provide(Layer.merge(sdk, http))), 600_000)
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: the afvalwijzer's own answers", () => {
  it.live("a made-up house number and the test postcode are refused", () =>
    Effect.gen(function*() {
      const sampled = yield* LiveSample.someAddress({ code: "1955" })
      const outcomes = yield* Effect.forEach([
        { ...sampled.input, houseNumber: 99999, houseLetter: "", addition: "" },
        { ...sampled.input, postCode: "0000ZZ", houseNumber: 1, houseLetter: "", addition: "" }
      ], sdkAnswer)
      assert.deepStrictEqual(outcomes, ["refused", "refused"])
    }).pipe(Effect.provide(Layer.merge(sdk, http))), 120_000)
})
