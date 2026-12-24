/**
 * Contract test against the real sites: the proof behind the registry, and
 * the canary for upstream drift. Skipped unless `KLIKO_LIVE=1`.
 *
 * For every served municipality (Borsele, Goes) it picks random addresses
 * from PDOK at run time and asks the full stack (PDOK locator, PDOK's address
 * register, the collectors) about them; for Goes also a sample of units with
 * an addition, counted on their own. Every "not found" is checked against the
 * site's own result page for the exact unit, which must not know it either.
 * It also asks each site about register-listed addresses in its neighbours
 * (each must come back "not found" from the result page's redirect), and
 * about a number, a letter and an addition that do not exist.
 *
 * The oracle shares no code with the SDK and does not read the calendar
 * files: it reads the municipality's printable calendar, the PDF the result
 * page offers per year. The PDF draws the year as a grid of day numbers with
 * an icon in each collection day's cell; the oracle finds each icon's day
 * from its position, and which stream an icon is from the result page's own
 * "Eerstvolgende inzameldata" (the days per stream, under the stream's name),
 * named with the oracle's own table. An icon only on days the page strikes
 * out (Goes marks a moved collection's old day) is not a collection. Kliko
 * must show exactly these days, from today on.
 *
 * Addresses are never written down or logged: only counts are, and the names
 * of streams no rule covers. Nor are the PDFs' titles (they hold the address).
 * About seven requests to a site per address, paced to about one a second.
 *
 *   KLIKO_LIVE=1 bunx vitest run packages/icalendar/test/live.test.ts
 *   KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=30 ...                 # more addresses per municipality
 *   KLIKO_LIVE=1 KLIKO_LIVE_REPORT=/tmp/icalendar.jsonl ...  # counts per municipality, one JSON line each
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Calendar, PickupType, PlainDate, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import { Pdok } from "@kliko/pdok"
import { LiveOutcome, LiveSample, PublicationWatch } from "@kliko/pdok/testing"
import { inflateSync } from "node:zlib"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import { collectors, ICalendar, Page, Registry, toCollector } from "../src/index.ts"
import { nameDays } from "./oracleNames.ts"
import { isUpstream302, unitsVerdict, unknownProblems, withinOneIn } from "./outcome.ts"
import { RECHECKS, recheckDue } from "./rechecks.ts"
import { type Control, controlProblems, FORMS, formAnswer, formKnows, samePage } from "./siteForm.ts"

const http = FetchHttpClient.layer
const sdk = ICalendar.layer.pipe(Layer.provide(Pdok.layerRegister()), Layer.provide(http))

/** The full stack: PDOK routes and lists addresses, the collectors answer. */
const stack = Calendar.layer(collectors).pipe(
  Layer.provide(ResponseCache.layerNone),
  Layer.provide(Pdok.layer().pipe(Layer.provide(http))),
  Layer.provideMerge(sdk),
  Layer.provideMerge(http)
)

/** What happened to one address, as a tag: errors are reduced to their tag, so a failure never prints the address. */
type Outcome =
  | "nextYear" // resolved at the expected collector; regular pickups after January next year
  | "thisYearOnly" // resolved; pickups, but none next calendar year
  | "noSchedule" // resolved; no pickups at the door
  | "elsewhere" // resolved at another collector
  | "missedPlain" // not found, no letter or addition
  | "missedSuffix" // not found or ambiguous, with a letter or addition
  | "notListedPlain" // NotListed (Borsele: a real address its calendar does not list), no letter or addition; its own form agrees
  | "notListedSuffix" // the same, with a letter or addition
  | `failed:${string}` // anything else, by error tag, twice in a row
  | `flaky:${string}` // failed once, then answered: reported, not failing

/**
 * Names no rule maps, seen and accepted as "check with your collector" (see VERIFICATION.md): Goes's
 * shared GFT container for flats, emptied on its own days, which residents never put out.
 */
const KNOWN_UNMAPPED: ReadonlyArray<string> = ["GFT Verzamelcontainer"]

/** The oracle could not read the site's own answer; `reason` is fixed text, never content. */
class OracleError extends Schema.TaggedError<OracleError>()("OracleError", { reason: Schema.String }) {}

/** What each stream on the result page is in Kliko, by the name the page gives it: the oracle's own table. */
/** Each served site as the oracle reaches it, written out here rather than taken from the registry. */
interface OracleSite {
  readonly host: string
  /** The result page's path for a postcode and house (`12A`, or at Goes `12A-3`). */
  readonly page: (postCode: string, house: string) => string
  /** The PDF links' pattern for a postcode and house, the year captured. */
  readonly pdf: (postCode: string, house: string) => string
  /** The calendar file links' pattern for a postcode and house, the year captured (checked for status only, never read). */
  readonly ics: (postCode: string, house: string) => string
  /** How the site writes an addition in a house, or null when it takes none. */
  readonly addition: ((house: string, addition: string) => string) | null
  /** Whether a home without kerbside collection is one whose page lists no next collections (Goes): checked both ways. */
  readonly datesList: boolean
}

const SITES: Record<string, OracleSite> = {
  borsele: {
    host: "https://afvalkalender.borsele.nl",
    page: (postCode, house) => `/afval/afvalkalender/${postCode}/${house}`,
    pdf: (postCode, house) => `/afval/afvalkalender/(\\d{4})/${postCode}-${house}\\.pdf`,
    ics: (postCode, house) => `/afval/afvalkalender/(\\d{4})/${postCode}-${house}\\.ics`,
    addition: null,
    datesList: false
  },
  goes: {
    host: "https://afvalkalender.goes.nl",
    page: (postCode, house) => `/${postCode}-${house}.html`,
    pdf: (postCode, house) => `/(\\d{4})/${postCode}-${house}\\.pdf`,
    ics: (postCode, house) => `/(\\d{4})/${postCode}-${house}\\.ics`,
    // As Goes's own form sends residents (observed 19 and 21 December 2026): joined, with a hyphen only between two
    // digits: `12-3`, `12A3` with a letter, `12B101` for an addition that starts with a letter.
    addition: (house, addition) => (/\d$/.test(house) && /^\d/.test(addition) ? `${house}-${addition}` : `${house}${addition}`),
    datesList: true
  }
}

const MONTHS = ["januari", "februari", "maart", "april", "mei", "juni", "juli", "augustus", "september", "oktober", "november", "december"]
const pad = (n: number) => String(n).padStart(2, "0")

/** One GET on a site, redirects not followed: the status and the body as bytes. */
const fetchBytes = (site: OracleSite, path: string) =>
  Effect.gen(function*() {
    const client = yield* HttpClient.HttpClient
    const response = yield* client.get(`${site.host}${path}`, {
      headers: { "User-Agent": "kliko-live-test (+https://github.com/nkootstra/kliko)" }
    }).pipe(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }))
    const bytes = new Uint8Array(yield* response.arrayBuffer)
    return { status: response.status, bytes }
  }).pipe(Effect.mapError((e) => (e instanceof OracleError ? e : new OracleError({ reason: "request failed" }))))

/**
 * The result page: the next days per stream (name → `YYYY-MM-DD`s) and the PDF per year, or none for an
 * unknown address. The days are from today on, so a first day without a year is this year's or, if
 * already past, next year's; each later one is in the year of the day before it, rolling over when the
 * month goes back (Goes lists a year ahead without years); a moved day counts as its new day (`<del>` dropped,
 * `<ins>` kept, the old day listed as cancelled); a Christmas-tree note on a day adds that day to a "kerstboom" stream.
 * A day moved into another year is also listed as `acrossYears`: no PDF draws it.
 */
const resultPage = (site: OracleSite, postCode: string, house: string, today: string) =>
  Effect.gen(function*() {
    const { status, bytes } = yield* fetchBytes(site, site.page(postCode, house))
    if (status === 302) return null
    if (status !== 200) return yield* new OracleError({ reason: `page HTTP ${status}` })
    const html = new TextDecoder().decode(bytes)
    const block = /<div id="garbage-dates"[\s\S]*?<h2>Downloads<\/h2>/.exec(html)?.[0] ?? ""
    const trees: Array<string> = []
    const cancelled: Array<string> = []
    const acrossYears: Array<{ name: string; days: Array<string> }> = []
    const streams = Array.from(block.matchAll(/<h3[^>]*>([^<]+)<\/h3>[\s\S]*?<ul class="garbage-dates-list">([\s\S]*?)<\/ul>/g), (m) => {
      let year = Number(today.slice(0, 4))
      let lastMonth = 0
      const days: Array<string> = []
      for (const item of (m[2] ?? "").matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)) {
        const struck = /<del>([\s\S]*?)<\/del>/.exec(item[1] ?? "")?.[1]
        const body = (item[1] ?? "").replace(/<del>[\s\S]*?<\/del>/g, "")
        const date = /(\d{1,2})\s+([a-z]+)(?:\s+(\d{4}))?/.exec(body.replace(/<[^>]+>/g, " ").toLowerCase())
        const month = MONTHS.indexOf(date?.[2] ?? "") + 1
        if (date === null || month === 0) continue
        if (date[3] !== undefined) year = Number(date[3])
        else if (lastMonth === 0 ? `${pad(month)}-${pad(Number(date[1]))}` < today.slice(5) : month < lastMonth) year += 1
        lastMonth = month
        const day = `${year}-${pad(month)}-${pad(Number(date[1]))}`
        days.push(day)
        if (/class="kerstboom"/.test(body)) trees.push(day)
        // The struck-out old day: same year as the new one, or the one before when it was in December and the new in January.
        const old = /(\d{1,2})\s+([a-z]+)/.exec((struck ?? "").replace(/<[^>]+>/g, " ").toLowerCase())
        const oldMonth = MONTHS.indexOf(old?.[2] ?? "") + 1
        if (old === null || oldMonth === 0) continue
        const oldDay = `${oldMonth === 12 && month === 1 ? year - 1 : oldMonth === 1 && month === 12 ? year + 1 : year}-${pad(oldMonth)}-${pad(Number(old[1]))}`
        cancelled.push(oldDay)
        if (oldDay.slice(0, 4) !== day.slice(0, 4)) acrossYears.push({ name: (m[1] ?? "").trim().toLowerCase(), days: [day] })
      }
      return { name: (m[1] ?? "").trim().toLowerCase(), days }
    })
    const all = trees.length > 0 ? [...streams, { name: "kerstboom", days: trees }] : streams
    const pdfs = Array.from(html.matchAll(new RegExp(`href="(${site.pdf(postCode, house)})"`, "g")), (m) => ({
      path: m[1] ?? "",
      year: Number(m[2])
    }))
    return { streams: all, pdfs, cancelled, acrossYears, datesList: html.includes('class="garbage-dates-list"') }
  })

/** The PDF's collection days: each icon's day, by its cell, and which picture it is (the page's XObject name). */
const pdfDays = (bytes: Uint8Array, year: number) =>
  Effect.gen(function*() {
    const text = Buffer.from(bytes).toString("latin1")
    const objects = new Map(Array.from(text.matchAll(/(?:^|\n)(\d+) 0 obj([\s\S]*?)endobj/g), (m) => [Number(m[1]), m[2] ?? ""]))
    const stream = (body: string) => {
      const raw = /stream\r?\n([\s\S]*)\r?\nendstream/.exec(body)?.[1]
      return raw === undefined ? undefined : inflateSync(Buffer.from(raw, "latin1")).toString("latin1")
    }
    const page = Array.from(objects.values()).find((o) => /\/Type \/Page\b(?!s)/.test(o))
    const content = stream(objects.get(Number(/\/Contents (\d+) 0 R/.exec(page ?? "")?.[1])) ?? "")
    if (content === undefined) return yield* new OracleError({ reason: "pdf: no page content" })
    // Day numbers are drawn black, week numbers white; each month's days restart at 1.
    const days = Arr.reduce(
      Array.from(content.matchAll(/q 0\.000 g BT ([\d.]+) ([\d.]+) Td \((\d+)\) Tj ET Q/g), (m) => ({ x: Number(m[1]), y: Number(m[2]), day: Number(m[3]) })),
      { month: 0, last: 99, cells: [] as Array<{ x: number; y: number; date: string }> },
      (acc, cell) => {
        const month = cell.day < acc.last ? acc.month + 1 : acc.month
        acc.cells.push({ x: cell.x, y: cell.y, date: `${year}-${pad(month)}-${pad(cell.day)}` })
        return { month, last: cell.day, cells: acc.cells }
      }
    )
    if (days.month !== 12) return yield* new OracleError({ reason: "pdf: not twelve months" })
    // Each icon's picture, by its XObject name: the same stream has the same picture in every PDF of an address.
    const images = new Map(Array.from(text.matchAll(/\/(I\d+) (\d+) 0 R/g), (m) => [m[1] ?? "", /stream\r?\n([\s\S]*)\r?\nendstream/.exec(objects.get(Number(m[2])) ?? "")?.[1] ?? ""]))
    const icons = Array.from(content.matchAll(/q [\d.]+ 0 0 [\d.]+ ([\d.]+) ([\d.]+) cm \/(I\d+) Do Q/g), (m) => ({ x: Number(m[1]), y: Number(m[2]), icon: m[3] ?? "" }))
    const placed = yield* Effect.forEach(icons, (icon) => {
      const cells = days.cells.filter((c) => icon.x - c.x > 0 && icon.x - c.x < 34 && Math.abs(icon.y - c.y) < 6)
      return cells.length === 1 && cells[0] !== undefined
        ? Effect.succeed({ date: cells[0].date, picture: images.get(icon.icon) ?? icon.icon })
        : Effect.fail(new OracleError({ reason: "pdf: an icon outside one day's cell" }))
    })
    return placed
  })

/**
 * The oracle: every day and stream a site's printable calendars show for an address between two
 * dates, as `date|KEY`, or null when the site does not know the address. Which stream each icon
 * stands for is named from the PDFs' pictures and the result page's listing alone (`nameDays` in
 * `oracleNames.ts`, tested offline); a next year's PDF is read with the names learned from this year's.
 */
const publishedDays = (site: OracleSite, input: Address.AddressInput, from: string, to: string) =>
  Effect.gen(function*() {
    const postCode = input.postCode.replace(/\s/g, "").toUpperCase()
    const plain = `${input.houseNumber}${(input.houseLetter ?? "").toUpperCase()}`
    const addition = (input.addition ?? "").toUpperCase()
    const house = addition === "" || site.addition === null ? plain : site.addition(plain, addition)
    const page = yield* resultPage(site, postCode, house, from)
    if (page === null) return null
    const wanted = page.pdfs.filter((p) => p.year >= Number(from.slice(0, 4)) && p.year <= Number(to.slice(0, 4)))
    const pdfs = yield* Effect.forEach(wanted, (pdf) =>
      Effect.gen(function*() {
        const { status, bytes } = yield* fetchBytes(site, pdf.path)
        if (status !== 200) return yield* new OracleError({ reason: `pdf HTTP ${status}` })
        return { year: pdf.year, days: yield* pdfDays(bytes, pdf.year) }
      }))
    const named = nameDays(pdfs, page.streams, page.cancelled, from, to, page.acrossYears)
    if (!named.ok) return yield* new OracleError({ reason: named.reason })
    return { days: named.days, until: named.until, sharedPicture: named.sharedPicture, datesList: page.datesList }
  })

/**
 * Whether the site's own address form knows the exact unit, typed as a resident would (`siteForm.ts`): never the
 * page path the SDK builds, so a unit both spell wrong cannot pass as "not found". Borsele's form is asked about
 * additions too (it refuses them).
 */
const siteKnows = (collectorId: string, input: Address.AddressInput) =>
  Effect.gen(function*() {
    const form = FORMS[collectorId]
    if (form === undefined) return yield* new OracleError({ reason: "no address form for this collector" })
    return yield* formKnows(form, input).pipe(Effect.mapError((e) => new OracleError({ reason: e.reason })))
  })

/** The site's path and house for an address, as the oracle writes them. */
const houseOf = (site: OracleSite, input: Address.AddressInput) => {
  const postCode = input.postCode.replace(/\s/g, "").toUpperCase()
  const plain = `${input.houseNumber}${(input.houseLetter ?? "").toUpperCase()}`
  const addition = (input.addition ?? "").toUpperCase()
  return { postCode, house: addition === "" || site.addition === null ? plain : site.addition(plain, addition) }
}

/** What a body is, by kind only: never its content. */
const kindOf = (status: number, bytes: Uint8Array): string => {
  if (status !== 200) return `HTTP ${status}`
  const head = new TextDecoder().decode(bytes.slice(0, 64)).trimStart()
  if (head === "") return "empty"
  if (head.startsWith("BEGIN:VCALENDAR")) return "a calendar"
  if (/^<(!doctype|html)/i.test(head)) return "an HTML page"
  return "something else"
}

/**
 * When Kliko could not read an address's calendar: what the site itself serves for it right now, by kind
 * (the result page's status and each linked file's status and kind), so a failure tells a page that
 * changed mid-read, an empty file and an HTML error page apart. Never logs a body or the address.
 */
const siteKinds = (collectorId: string, input: Address.AddressInput) =>
  Effect.gen(function*() {
    const site = SITES[collectorId]
    if (site === undefined) return "no oracle site"
    const { postCode, house } = houseOf(site, input)
    const page = yield* fetchBytes(site, site.page(postCode, house))
    if (page.status !== 200) return `page ${kindOf(page.status, page.bytes)}`
    const html = new TextDecoder().decode(page.bytes)
    const paths = Arr.dedupe(Arr.map([...html.matchAll(new RegExp(site.ics(postCode, house), "g"))], (m) => m[0]))
    const files = yield* Effect.forEach(paths, (path) =>
      Effect.map(fetchBytes(site, path), ({ status, bytes }) => `${path.match(/(\d{4})/)?.[1] ?? "?"} ${kindOf(status, bytes)}`))
    return `page 200, files: ${files.length === 0 ? "none linked" : files.join(", ")}`
  }).pipe(Effect.catch((e) => Effect.succeed(`oracle ${e.reason}`)))

/**
 * The SDK's own fixed reason for an unreadable answer, asked once more of the SDK alone, one year at a time
 * (never response content): `(kliko by year: 2026 HTTP 302, 2027 read)`, so a redirect is tied to its year.
 */
const sdkIssue = (collectorId: string, addressId: Address.AddressId, from: PlainDate.PlainDate, to: PlainDate.PlainDate) =>
  Effect.gen(function*() {
    const source = entryOf(collectorId).source
    if (source === null) return ""
    const api = yield* ICalendar
    const years = Arr.range(PlainDate.toParts(from).year, PlainDate.toParts(to).year)
    const kinds = yield* Effect.forEach(years, (year) => {
      const first = PlainDate.firstOfYear(year)
      const last = PlainDate.lastOfYear(year)
      return api.calendar(source, { addressId, from: from > first ? from : first, to: to < last ? to : last }).pipe(
        Effect.map(() => `${year} read`),
        Effect.catch((error) =>
          Effect.succeed(`${year} ${error._tag === "UpstreamHttpError" ? `HTTP ${error.status}` : error._tag}`))
      )
    })
    return ` (kliko by year: ${kinds.join(", ")})`
  })

const NOT_REGULAR: ReadonlyArray<string> = ["TREE", "BRANCHES", "TEXTILE", "MOBILE_DROP_OFF"]

const classify = (collectorId: string, sampled: LiveSample.Sampled, seen: Array<string>, fidelity: Array<string>, sharedPicture: Array<string>, stopped: Array<ReadonlyArray<string>>) =>
  Effect.gen(function*() {
    const calendar = yield* Calendar.Calendar
    const today = yield* PlainDate.today()
    const at = yield* calendar.resolve(sampled.input)
    if (at.collector.id !== collectorId) return "elsewhere" satisfies Outcome
    const to = PlainDate.addDays(today, 400)
    const all = yield* calendar.pickups(at, { from: CoreTesting.lookBack(today), to }).pipe(
      Effect.catchTag("CollectorUnavailable", (unavailable) =>
        Effect.gen(function*() {
          const kinds = yield* siteKinds(collectorId, sampled.input)
          const issue = yield* sdkIssue(collectorId, at.address.id, CoreTesting.lookBack(today), to)
          return yield* new OracleError({ reason: `kliko ${LiveOutcome.describe(unavailable)}${issue}; site now: ${kinds}` })
        }))
    )
    const pickups = Arr.filter(all, (p) => p.date >= today)
    const site = SITES[collectorId]
    if (site === undefined) return "failed:no oracle site for this collector" satisfies Outcome
    const published = yield* publishedDays(site, sampled.input, today, to)
    if (published === null) return "failed:the site does not know an address Kliko found" satisfies Outcome
    // A unit (letter or addition): the site's own form must send the resident to exactly the page the oracle reads
    // the unit's days from, so the days compared are that unit's as the site means it.
    if (sampled.hasSuffix) {
      const form = FORMS[collectorId]
      if (form === undefined) return "failed:no address form for this collector" satisfies Outcome
      const { postCode, house } = houseOf(site, sampled.input)
      const answer = yield* formAnswer(form, sampled.input).pipe(Effect.mapError((e) => new OracleError({ reason: e.reason })))
      if (!samePage(answer, site.page(postCode, house))) return "failed:the site's own form sends the unit to another page" satisfies Outcome
      // And Kliko reads that same page: the SDK's own path for the unit, never a page the form does not show residents.
      const source = entryOf(collectorId).source
      const key = { postCode, houseNumber: String(sampled.input.houseNumber), houseLetter: (sampled.input.houseLetter ?? "").toUpperCase(), addition: (sampled.input.addition ?? "").toUpperCase() }
      if (source === null || !samePage(answer, Page.pagePath(source, key))) return "failed:the site's own form sends the unit to a page other than Kliko's" satisfies Outcome
    }
    // Where the oracle can name days only as far as the page lists them, Kliko's days are compared as far.
    const shown = Arr.dedupe(Arr.map(Arr.filter(pickups, (p) => p.date <= published.until), (p) => `${p.date}|${PickupType.key(p.type)}`))
    if (published.sharedPicture) sharedPicture.push(published.until)
    // Kliko reads an empty file as "no kerbside pickups" only where the page lists no next collections. Both ways
    // must hold for every home, so a template that drops the list fails here, loudly, rather than empty answers.
    if (site.datesList && published.datesList !== pickups.length > 0) {
      return (published.datesList ? "failed:the page lists collections, Kliko shows none" : "failed:Kliko shows collections, the page lists none") satisfies Outcome
    }
    fidelity.push(CoreTesting.compareDays(published.days, shown))
    seen.push(...Arr.map(Arr.filter(pickups, (p) => PickupType.PickupType.guards.Unknown(p.type)), (p) => PickupType.key(p.type)))
    // The days just past count too: a home whose bins stopped then is "this year only", not a home without bins.
    const regular = Arr.filter(all, (p) => !Arr.contains(NOT_REGULAR, PickupType.key(p.type)) && !PickupType.PickupType.guards.Unknown(p.type))
    // In December next year must be published (a pickup after January); otherwise the calendar must run two weeks ahead.
    // A dated switch moves the bar to this collector's own window in the municipality.
    stopped.push(CoreTesting.stoppedTypes(regular, today, CoreTesting.windowAt(calendar.collectors, at)))
    return CoreTesting.calendarOf(regular, today, CoreTesting.windowAt(calendar.collectors, at)) satisfies Outcome
  }).pipe(
    Effect.catch((error): Effect.Effect<Outcome, never, HttpClient.HttpClient> => {
      if (error._tag === "CollectorUnavailable") return Effect.succeed(LiveOutcome.failed(error) satisfies Outcome)
      if (error._tag === "OracleError") return Effect.succeed(`failed:${error.reason.startsWith("kliko ") ? error.reason.slice(6) : `oracle ${error.reason}`}` satisfies Outcome)
      const missed: Outcome = sampled.hasSuffix || error._tag === "AmbiguousAddress" ? "missedSuffix" : "missedPlain"
      // NotListed (Borsele, the owner's decision of 18 December 2026): a real address its calendar does not list.
      // Its own address form must not know the exact unit either, as for "not found".
      if (error._tag === "NotListed") {
        const notListed: Outcome = sampled.hasSuffix ? "notListedSuffix" : "notListedPlain"
        return siteKnows(collectorId, sampled.input).pipe(
          Effect.map((known): Outcome => (known ? "failed:NotListed, but the site's own form knows the unit" : notListed)),
          Effect.catch((e) => Effect.succeed(`failed:oracle ${e.reason}` satisfies Outcome))
        )
      }
      if (error._tag !== "AddressNotFound" && error._tag !== "AmbiguousAddress") return Effect.succeed(`failed:${error._tag}` satisfies Outcome)
      // "Not found" must agree with the site: its own address form must not know the exact unit either.
      return siteKnows(collectorId, sampled.input).pipe(
        Effect.map((known): Outcome => (known ? "failed:not found, but the site's own form knows the unit" : missed)),
        Effect.catch((e) => Effect.succeed(`failed:oracle ${e.reason}` satisfies Outcome))
      )
    })
  )

const count = (outcomes: ReadonlyArray<Outcome>, outcome: Outcome) => Arr.filter(outcomes, (o) => o === outcome).length

/** About seven requests to the site per address. */
const PACE = "6 seconds"

const sample = (collectorId: string, area: LiveSample.Area, samples: number) =>
  Effect.gen(function*() {
    const seen: Array<string> = []
    const fidelity: Array<string> = []
    const sharedPicture: Array<string> = []
    const stopped: Array<ReadonlyArray<string>> = []
    const sampled = yield* LiveSample.randomAddresses(area, samples)
    // Units with an addition, counted on their own: resolved, not found, and the same days as the PDFs.
    const additions = { tried: 0, resolved: 0, notFound: 0, sameDaysAsPublished: 0 }
    const outcomes = yield* Effect.forEach(sampled, (s) =>
      Effect.gen(function*() {
        const before = fidelity.length
        const outcome = yield* CoreTesting.retryFailedOnce(classify(collectorId, s, seen, fidelity, sharedPicture, stopped))
        if ((s.input.addition ?? "") !== "") {
          additions.tried += 1
          if (outcome === "nextYear" || outcome === "thisYearOnly" || outcome === "noSchedule") additions.resolved += 1
          if (outcome === "missedSuffix") additions.notFound += 1
          if (fidelity.length > before && fidelity[fidelity.length - 1] === "same") additions.sameDaysAsPublished += 1
        }
        return outcome
      }).pipe(Effect.tap(() => Effect.sleep(PACE))))
    // The run's control: the site's own form must know one home Kliko found (`siteForm.ts`).
    const found = sampled.find((_, i) => {
      const o = outcomes[i]
      return o === "nextYear" || o === "thisYearOnly" || o === "noSchedule"
    })
    const form = FORMS[collectorId]
    const control: Control = found === undefined
      ? "none found"
      : form === undefined
      ? "error: no address form for this collector"
      : yield* formKnows(form, found.input).pipe(
        Effect.map((known): Control => (known ? "known" : "unknown")),
        Effect.catch((e) => Effect.succeed<Control>(`error: ${e.reason}`))
      )
    return {
      formControl: [control],
      tried: outcomes.length,
      withSuffix: Arr.filter(sampled, (x) => x.hasSuffix).length,
      additionsTried: additions.tried,
      additionsResolved: additions.resolved,
      additionsNotFound: additions.notFound,
      additionsSameDays: additions.sameDaysAsPublished,
      nextYear: count(outcomes, "nextYear"),
      thisYearOnly: count(outcomes, "thisYearOnly"),
      stoppedTypes: CoreTesting.countStopped(stopped),
      noSchedule: count(outcomes, "noSchedule"),
      elsewhere: count(outcomes, "elsewhere"),
      missedPlain: count(outcomes, "missedPlain"),
      missedSuffix: count(outcomes, "missedSuffix"),
      notListedPlain: count(outcomes, "notListedPlain"),
      notListedSuffix: count(outcomes, "notListedSuffix"),
      // Kliko got a redirect for a linked year's file, twice, and the site's own link for that same year redirects as well (`outcome.ts`).
      upstream302: Arr.filter(outcomes, isUpstream302).length,
      failed: Arr.filter(outcomes, (o) => o.startsWith("failed:") && !isUpstream302(o)),
      flaky: Arr.filter(outcomes, (o) => o.startsWith("flaky:")),
      unknownTypes: Arr.dedupe(seen),
      sameDaysAsPublished: Arr.filter(fidelity, (f) => f === "same").length,
      // Homes with a picture drawn for two streams: compared only as far as the page lists days.
      sharedPicture: sharedPicture.length,
      differentDays: Arr.filter(fidelity, (f) => f !== "same")
    }
  })

const SAMPLES = Number(process.env["KLIKO_LIVE_SAMPLES"] ?? "4")
const timeoutFor = (samples: number) => 120_000 + samples * 25_000

const report = (line: Record<string, unknown>) => LiveSample.report({ entry: "icalendar", ...line })

const served = Arr.flatMap(Registry.entries, (entry) => Arr.map(entry.served, (municipality) => ({ collector: entry.id, municipality })))

type Tally = Effect.Success<ReturnType<typeof sample>>

/** Every rule but the 1 in 30, which `nextYearVerdict` judges: these fail at once, on the first sample and on a recheck. */
/** Plain addresses a site may not know, 1 in this many, by collector without `unlisted`: the owner's decision of 17 December 2026. Absent: none. */
const PLAIN_NOT_FOUND: Record<string, number> = { goes: 20 }

/** Plain addresses Borsele's calendar may not list, 1 in this many: the owner's decision of 18 December 2026. */
const NOT_LISTED_RATE = 30

/** Homes whose linked year redirects at the site as well, 1 in this many at most: the owner's decision of 17 December 2026. */
const UPSTREAM_302_RATE = 30

const strict = (collector: string, tally: Tally) => {
  assert.deepStrictEqual(Arr.flatMap(tally.formControl, (c) => controlProblems(c)), [], "the site's own form knows a home Kliko found")
  assert.deepStrictEqual(tally.failed, [], "no lookup failed")
  assert.deepStrictEqual(tally.differentDays, [], "Kliko shows exactly the days and streams the municipality's printable calendar shows")
  assert.strictEqual(tally.elsewhere, 0, "no address resolves at another collector")
  // Addresses the site does not know (`outcome.ts`, offline-tested): Borsele's are NotListed (the owner's decision of
  // 18 December 2026), Goes's "not found" (17 December 2026); each was confirmed with the site's own form.
  assert.deepStrictEqual(
    unknownProblems({ plain: tally.tried - tally.withSuffix, ...tally }, {
      unlisted: Arr.isReadonlyArrayNonEmpty(entryOf(collector).unlisted),
      notListedRate: NOT_LISTED_RATE,
      plainRate: PLAIN_NOT_FOUND[collector]
    }),
    [],
    `addresses the site does not know (${tally.missedPlain} plain not found, ${tally.notListedPlain} plain not listed, of ${tally.tried - tally.withSuffix} plain)`
  )
  // A year whose file the site's own link redirects too, the owner's decision of 17 December 2026: at most 1 in UPSTREAM_302_RATE homes.
  assert.isTrue(withinOneIn(tally.upstream302, tally.tried, UPSTREAM_302_RATE), `at most 1 in ${UPSTREAM_302_RATE} homes gets a redirect for a linked year (${tally.upstream302} of ${tally.tried})`)
  assert.isAbove(tally.nextYear, 0, "random addresses here resolve with next year's pickups")
  assert.deepStrictEqual(Arr.difference(tally.unknownTypes, KNOWN_UNMAPPED), [], "every name the files list is mapped or known")
}

/** A recheck's own limit: 30 fresh homes and more at about seven requests a second apart each. */
const RECHECK_LIMIT = LiveSample.recheckLimit(12_000)

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: every served municipality", () => {
  it.live.each(served)("$collector: $municipality.name", ({ collector, municipality }) =>
    Effect.gen(function*() {
      const samples = yield* LiveSample.samplesWanted
      const tally = yield* sample(collector, { code: municipality.code }, samples)
      report({ code: municipality.code, ...tally })
      strict(collector, tally)
      // At most 1 in 30 sampled homes with a calendar may lack next year, the owner's decision (see VERIFICATION.md).
      // A nightly sample that breaks it is rechecked at 30 fresh homes and judged on those alone.
      const first = LiveSample.nextYearVerdict({ asked: samples, ...tally }, "first")
      if (first !== "recheck") return assert.strictEqual(first, "pass", LiveSample.verdictMessage(first))
      const recheck = yield* LiveSample.recheckSample((n) => sample(collector, { code: municipality.code }, n)).pipe(Effect.timeout(RECHECK_LIMIT))
      report({ code: municipality.code, recheck: true, ...recheck })
      strict(collector, recheck)
      const verdict = LiveSample.nextYearVerdict({ asked: LiveSample.RECHECK_DRAWS, ...recheck }, "recheck")
      assert.strictEqual(verdict, "pass", LiveSample.verdictMessage(verdict))
    }).pipe(Effect.provide(stack)), timeoutFor(SAMPLES) + RECHECK_LIMIT)
})

/** The rules every sample of Goes's units must keep, first and recheck alike: a unit never gets another unit's days. */
const unitGuards = (tally: Tally) => {
  assert.deepStrictEqual(Arr.flatMap(tally.formControl, (c) => controlProblems(c)), [], "the site's own form knows a unit Kliko found")
  assert.deepStrictEqual(tally.failed, [], "no lookup failed")
  assert.deepStrictEqual(tally.differentDays, [], "a unit's days are exactly its own printable calendar's")
  assert.strictEqual(tally.elsewhere, 0, "no unit resolves at another collector")
  assert.strictEqual(tally.additionsSameDays, tally.additionsResolved, "every resolved unit matches its own PDFs")
}

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: Goes's units with an addition", () => {
  it.live("each is answered as exactly that unit, with the days its own PDFs show, or not found; never another unit's", () =>
    Effect.gen(function*() {
      const area = { code: "0664", filter: "huisnummertoevoeging:*" }
      const samples = Math.max(6, Math.ceil(SAMPLES / 3))
      const tally = yield* sample("goes", area, samples)
      report({ code: "0664", sample: "additions", ...tally })
      unitGuards(tally)
      // About half of Goes's units are unknown to it (the owner accepted it, 17 December 2026). A sample where none
      // resolves is rechecked with 30 fresh units and judged on those alone (the owner's decision of 18 December 2026).
      const first = unitsVerdict(tally.additionsResolved, "first")
      if (first !== "recheck") return
      const recheck = yield* sample("goes", area, LiveSample.RECHECK_HOMES).pipe(Effect.timeout(RECHECK_LIMIT))
      report({ code: "0664", sample: "additions", recheck: true, ...recheck })
      unitGuards(recheck)
      assert.strictEqual(unitsVerdict(recheck.additionsResolved, "recheck"), "pass", "Goes answers units with an addition: none of 30 fresh units resolved either")
    }).pipe(Effect.provide(stack)), timeoutFor(Math.max(6, Math.ceil(SAMPLES / 3))) + RECHECK_LIMIT)
})

/** Each served site's neighbours, with calendars of their own: the site must know none of their addresses. */
const NEIGHBOURS = [
  { collector: "borsele", code: "0664", name: "Goes" },
  { collector: "borsele", code: "0678", name: "Kapelle" },
  { collector: "goes", code: "0654", name: "Borsele" },
  { collector: "goes", code: "0678", name: "Kapelle" }
]

const entryOf = (collectorId: string) => {
  const found = Registry.entries.find((e) => e.id === collectorId)
  if (found === undefined) throw new Error(`no entry ${collectorId}`)
  return found
}

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: neighbours never reach a site", () => {
  it.live.each(NEIGHBOURS)("$name is not $collector's", ({ collector: collectorId, code }) =>
    Effect.gen(function*() {
      const collector = toCollector(entryOf(collectorId), yield* ICalendar)
      // Plain addresses only: each is in the register, so it reaches the site's result page, whose redirect must read as "not found".
      const sampled = (yield* LiveSample.randomAddresses({ code }, 8)).filter((s) => !s.hasSuffix).slice(0, 4)
      const outcomes = yield* Effect.forEach(sampled, (s) =>
        Effect.orDie(Address.toQuery(s.input)).pipe(
          Effect.flatMap(collector.findAddresses),
          // Reduced to a tag first: a surprise success would otherwise print the address.
          Effect.map(() => "found"),
          Effect.catch((error) => Effect.succeed(typeof error === "object" && error !== null && "_tag" in error ? String(error._tag) : "error")),
          Effect.tap(() => Effect.sleep("2 seconds"))
        ))
      assert.isAtLeast(outcomes.length, 3)
      assert.deepStrictEqual(Arr.dedupe(outcomes), ["AddressNotFound"])
    }).pipe(Effect.provide(Layer.merge(sdk, http))), 90_000)
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: each site's own answers", () => {
  it.live.each(served)("$collector: a number and a letter that do not exist are AddressNotFound; so is an addition", ({ collector: collectorId, municipality }) =>
    Effect.gen(function*() {
      const c = toCollector(entryOf(collectorId), yield* ICalendar)
      const sampled = yield* LiveSample.someAddress({ code: municipality.code })
      const outcomes = yield* Effect.forEach(
        [{ houseNumber: "99999" }, { houseNumber: sampled.input.houseNumber, houseLetter: "Z" }, { houseNumber: sampled.input.houseNumber, addition: "ZZ9" }],
        (input) =>
          Effect.orDie(Address.toQuery({ postCode: sampled.input.postCode, ...input })).pipe(
            Effect.flatMap(c.findAddresses),
            Effect.map(() => "found"),
            Effect.catch((e) => Effect.succeed(e._tag)),
            Effect.tap(() => Effect.sleep("1 second"))
          )
      )
      assert.deepStrictEqual(outcomes, ["AddressNotFound", "AddressNotFound", "AddressNotFound"])
    }).pipe(Effect.provide(Layer.merge(sdk, http))), 60_000)
})

// No request: a left-out municipality whose reason names a date is a reminder in the summary, and "due" the day after.
describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: left-out municipalities with a dated recheck", () => {
  it.live.each(RECHECKS)("$name: recheck from $from", (recheck) =>
    Effect.gen(function*() {
      const due = recheckDue(recheck.from, yield* PlainDate.today())
      PublicationWatch.remind({ watch: `${recheck.name} rechecked from ${recheck.from}`, code: recheck.code, due })
      assert.isFalse(due, `due since ${recheck.from}: ${recheck.then} (see .github/live-check.md)`)
    }))
})
