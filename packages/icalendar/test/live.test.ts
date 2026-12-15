/**
 * Contract test against the real site: the proof behind the registry, and
 * the canary for upstream drift. Skipped unless `KLIKO_LIVE=1`.
 *
 * For every served municipality it picks random addresses from PDOK at run
 * time and asks the full stack (PDOK locator, PDOK's address register, the
 * collectors) about them. It also asks Borsele's site about register-listed
 * addresses in two neighbours (each must come back "not found" from the
 * result page's redirect), and about a number, a letter and an addition that
 * do not exist (the register or the SDK refuses those before the site).
 *
 * The oracle shares no code with the SDK and does not read the calendar
 * files: it reads the municipality's printable calendar, the PDF the result
 * page offers per year. The PDF draws the year as a grid of day numbers with
 * an icon in each collection day's cell; the oracle finds each icon's day
 * from its position, and which stream an icon is from the result page's own
 * "Eerstvolgende inzameldata" (the next days per stream, under the stream's
 * name), named with the oracle's own table. Kliko must show exactly these
 * days, from today on.
 *
 * Addresses are never written down or logged: only counts are, and the names
 * of streams no rule covers. Nor are the PDFs' titles (they hold the address).
 * About seven requests to the site per address, paced to about one a second.
 *
 *   KLIKO_LIVE=1 bunx vitest run packages/icalendar/test/live.test.ts
 *   KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=30 ...                 # more addresses per municipality
 *   KLIKO_LIVE=1 KLIKO_LIVE_REPORT=/tmp/icalendar.jsonl ...  # counts per municipality, one JSON line each
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Calendar, PickupType, PlainDate, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import { Pdok } from "@kliko/pdok"
import { LiveSample } from "@kliko/pdok/testing"
import { inflateSync } from "node:zlib"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import { collectors, ICalendar, Registry, toCollector } from "../src/index.ts"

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
  | `failed:${string}` // anything else, by error tag, twice in a row
  | `flaky:${string}` // failed once, then answered: reported, not failing

/** Names no rule maps, seen and accepted as "check with your collector" (see VERIFICATION.md). None so far. */
const KNOWN_UNMAPPED: ReadonlyArray<string> = []

/** The oracle could not read the site's own answer; `reason` is fixed text, never content. */
class OracleError extends Schema.TaggedError<OracleError>()("OracleError", { reason: Schema.String }) {}

/** What each stream on the result page is in Kliko, by the name the page gives it: the oracle's own table. */
const ORACLE_KEYS: Record<string, string> = {
  "groene container": "GREEN",
  "grijze container": "GREY",
  "papierinzameling": "PAPER"
}

const MONTHS = ["januari", "februari", "maart", "april", "mei", "juni", "juli", "augustus", "september", "oktober", "november", "december"]
const pad = (n: number) => String(n).padStart(2, "0")

/** One GET on Borsele's site, redirects not followed: the status and the body as bytes. */
const fetchBytes = (path: string) =>
  Effect.gen(function*() {
    const client = yield* HttpClient.HttpClient
    const response = yield* client.get(`https://afvalkalender.borsele.nl${path}`, {
      headers: { "User-Agent": "kliko-live-test (+https://github.com/nkootstra/kliko)" }
    }).pipe(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }))
    const bytes = new Uint8Array(yield* response.arrayBuffer)
    return { status: response.status, bytes }
  }).pipe(Effect.mapError((e) => (e instanceof OracleError ? e : new OracleError({ reason: "request failed" }))))

/** The result page: the next days per stream (name → `YYYY-MM-DD`s) and the PDF per year, or none for an unknown address. */
const resultPage = (postCode: string, house: string, today: string) =>
  Effect.gen(function*() {
    const { status, bytes } = yield* fetchBytes(`/afval/afvalkalender/${postCode}/${house}`)
    if (status === 302) return null
    if (status !== 200) return yield* new OracleError({ reason: `page HTTP ${status}` })
    const html = new TextDecoder().decode(bytes)
    const block = /<div id="garbage-dates"[\s\S]*?<h2>Downloads<\/h2>/.exec(html)?.[0] ?? ""
    const streams = Array.from(block.matchAll(/<h3>([^<]+)<\/h3>[\s\S]*?<ul class="garbage-dates-list">([\s\S]*?)<\/ul>/g), (m) => ({
      name: (m[1] ?? "").trim().toLowerCase(),
      days: Array.from((m[2] ?? "").matchAll(/<li>\s*\w+\s+(\d{1,2})\s+(\w+)(?:\s+(\d{4}))?\s*<\/li>/g), (d) =>
        `${d[3] ?? today.slice(0, 4)}-${pad(MONTHS.indexOf((d[2] ?? "").toLowerCase()) + 1)}-${pad(Number(d[1]))}`)
    }))
    const pdfs = Array.from(html.matchAll(new RegExp(`href="(/afval/afvalkalender/(\\d{4})/${postCode}-${house}\\.pdf)"`, "g")), (m) => ({
      path: m[1] ?? "",
      year: Number(m[2])
    }))
    return { streams, pdfs }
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
 * The oracle: every day and stream Borsele's printable calendars show for an address between two
 * dates, as `date|KEY`, or null when the site does not know the address. An icon's picture is named
 * by the stream whose next days on the result page it covers, in any of the address's PDFs (two
 * streams can share a day, so the one with the most such days names it; a tie names nothing). So a
 * next year's PDF is read with the names learned from this year's.
 */
const publishedDays = (input: Address.AddressInput, from: string, to: string) =>
  Effect.gen(function*() {
    const postCode = input.postCode.replace(/\s/g, "").toUpperCase()
    const house = `${input.houseNumber}${(input.houseLetter ?? "").toUpperCase()}`
    const page = yield* resultPage(postCode, house, from)
    if (page === null) return null
    const wanted = page.pdfs.filter((p) => p.year >= Number(from.slice(0, 4)) && p.year <= Number(to.slice(0, 4)))
    const pdfs = yield* Effect.forEach(wanted, (pdf) =>
      Effect.gen(function*() {
        const { status, bytes } = yield* fetchBytes(pdf.path)
        if (status !== 200) return yield* new OracleError({ reason: `pdf HTTP ${status}` })
        return { year: pdf.year, days: yield* pdfDays(bytes, pdf.year) }
      }))
    const names = new Map<string, string>()
    for (const pdf of pdfs) {
      for (const picture of new Set(pdf.days.map((d) => d.picture))) {
        const own = pdf.days.filter((d) => d.picture === picture).map((d) => d.date)
        const covering = page.streams
          .map((s) => ({ name: s.name, days: s.days.filter((day) => day.startsWith(String(pdf.year))) }))
          .filter((s) => s.days.length > 0 && s.days.every((day) => own.includes(day)))
          .sort((x, y) => y.days.length - x.days.length)
        const [best, next] = covering
        if (best !== undefined && (next === undefined || next.days.length < best.days.length)) names.set(picture, best.name)
      }
    }
    const inRange = pdfs.flatMap((pdf) => pdf.days.filter((d) => d.date >= from && d.date <= to))
    const named = yield* Effect.forEach(inRange, (d) => {
      const name = names.get(d.picture)
      return name === undefined
        ? Effect.fail(new OracleError({ reason: "pdf: an icon no stream on the page names" }))
        : Effect.succeed(`${d.date}|${ORACLE_KEYS[name] ?? name}`)
    })
    return Arr.dedupe(named)
  })

const NOT_REGULAR: ReadonlyArray<string> = ["TREE", "BRANCHES", "TEXTILE", "MOBILE_DROP_OFF"]

const classify = (collectorId: string, sampled: LiveSample.Sampled, seen: Array<string>, fidelity: Array<string>) =>
  Effect.gen(function*() {
    const calendar = yield* Calendar.Calendar
    const today = yield* PlainDate.today()
    const at = yield* calendar.resolve(sampled.input)
    if (at.collector.id !== collectorId) return "elsewhere" satisfies Outcome
    const to = PlainDate.addDays(today, 400)
    const pickups = yield* calendar.pickups(at, { from: today, to })
    const published = yield* publishedDays(sampled.input, today, to)
    if (published === null) return "failed:the site does not know an address Kliko found" satisfies Outcome
    const shown = Arr.dedupe(Arr.map(pickups, (p) => `${p.date}|${PickupType.key(p.type)}`))
    fidelity.push(CoreTesting.compareDays(published, shown))
    seen.push(...Arr.map(Arr.filter(pickups, (p) => PickupType.PickupType.guards.Unknown(p.type)), (p) => PickupType.key(p.type)))
    const regular = Arr.filter(pickups, (p) => !Arr.contains(NOT_REGULAR, PickupType.key(p.type)) && !PickupType.PickupType.guards.Unknown(p.type))
    if (regular.length === 0) return "noSchedule" satisfies Outcome
    // In December next year must be published (a pickup after January); otherwise the calendar must run two weeks ahead.
    // A dated switch moves the bar to this collector's own window in the municipality.
    const reach = CoreTesting.reach(today, CoreTesting.windowAt(calendar.collectors, at))
    return (Arr.some(regular, (p) => p.date > reach) ? "nextYear" : "thisYearOnly") satisfies Outcome
  }).pipe(
    Effect.catch((error): Effect.Effect<Outcome> => {
      if (error._tag === "CollectorUnavailable") return Effect.succeed(`failed:${error.detail}` satisfies Outcome)
      if (error._tag === "OracleError") return Effect.succeed(`failed:oracle ${error.reason}` satisfies Outcome)
      const missed: Outcome = sampled.hasSuffix || error._tag === "AmbiguousAddress" ? "missedSuffix" : "missedPlain"
      return Effect.succeed(error._tag === "AddressNotFound" || error._tag === "AmbiguousAddress" ? missed : (`failed:${error._tag}` satisfies Outcome))
    })
  )

const count = (outcomes: ReadonlyArray<Outcome>, outcome: Outcome) => Arr.filter(outcomes, (o) => o === outcome).length

/** About seven requests to the site per address. */
const PACE = "6 seconds"

const sample = (collectorId: string, area: LiveSample.Area, samples: number) =>
  Effect.gen(function*() {
    const seen: Array<string> = []
    const fidelity: Array<string> = []
    const sampled = yield* LiveSample.randomAddresses(area, samples)
    const outcomes = yield* Effect.forEach(sampled, (s) =>
      CoreTesting.retryFailedOnce(classify(collectorId, s, seen, fidelity)).pipe(Effect.tap(() => Effect.sleep(PACE))))
    return {
      tried: outcomes.length,
      withSuffix: Arr.filter(sampled, (x) => x.hasSuffix).length,
      nextYear: count(outcomes, "nextYear"),
      thisYearOnly: count(outcomes, "thisYearOnly"),
      noSchedule: count(outcomes, "noSchedule"),
      elsewhere: count(outcomes, "elsewhere"),
      missedPlain: count(outcomes, "missedPlain"),
      missedSuffix: count(outcomes, "missedSuffix"),
      failed: Arr.filter(outcomes, (o) => o.startsWith("failed:")),
      flaky: Arr.filter(outcomes, (o) => o.startsWith("flaky:")),
      unknownTypes: Arr.dedupe(seen),
      sameDaysAsPublished: Arr.filter(fidelity, (f) => f === "same").length,
      differentDays: Arr.filter(fidelity, (f) => f !== "same")
    }
  })

const SAMPLES = Number(process.env["KLIKO_LIVE_SAMPLES"] ?? "4")
const timeoutFor = (samples: number) => 120_000 + samples * 25_000

const report = (line: Record<string, unknown>) => LiveSample.report({ entry: "icalendar", ...line })

const served = Arr.flatMap(Registry.entries, (entry) => Arr.map(entry.served, (municipality) => ({ collector: entry.id, municipality })))

type Tally = Effect.Success<ReturnType<typeof sample>>

/** Every rule but the 1 in 30, which `nextYearVerdict` judges: these fail at once, on the first sample and on a recheck. */
const strict = (tally: Tally) => {
  assert.deepStrictEqual(tally.failed, [], "no lookup failed")
  assert.deepStrictEqual(tally.differentDays, [], "Kliko shows exactly the days and streams the municipality's printable calendar shows")
  assert.strictEqual(tally.elsewhere, 0, "no address resolves at another collector")
  assert.strictEqual(tally.missedPlain, 0, "every plain address resolves")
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
      strict(tally)
      // At most 1 in 30 sampled homes with a calendar may lack next year, the owner's decision (see VERIFICATION.md).
      // A nightly sample that breaks it is rechecked at 30 fresh homes and judged on those alone.
      const first = LiveSample.nextYearVerdict({ asked: samples, ...tally }, "first")
      if (first !== "recheck") return assert.strictEqual(first, "pass", LiveSample.verdictMessage(first))
      const recheck = yield* LiveSample.recheckSample((n) => sample(collector, { code: municipality.code }, n)).pipe(Effect.timeout(RECHECK_LIMIT))
      report({ code: municipality.code, recheck: true, ...recheck })
      strict(recheck)
      const verdict = LiveSample.nextYearVerdict({ asked: LiveSample.RECHECK_DRAWS, ...recheck }, "recheck")
      assert.strictEqual(verdict, "pass", LiveSample.verdictMessage(verdict))
    }).pipe(Effect.provide(stack)), timeoutFor(SAMPLES) + RECHECK_LIMIT)
})

/** Neighbours with calendars of their own: Borsele's site must know none of their addresses. */
const NEIGHBOURS = [{ code: "0664", name: "Goes" }, { code: "0678", name: "Kapelle" }]

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: neighbours never reach Borsele", () => {
  it.live.each(NEIGHBOURS)("$name is not Borsele's", ({ code }) =>
    Effect.gen(function*() {
      const [borsele] = Registry.entries
      const collector = toCollector(borsele, yield* ICalendar)
      const outcomes = yield* Effect.forEach(Arr.makeBy(4, () => code), (c) =>
        LiveSample.someAddress({ code: c }).pipe(
          Effect.flatMap((s) => Effect.orDie(Address.toQuery(s.input))),
          Effect.flatMap(collector.findAddresses),
          // Reduced to a tag first: a surprise success would otherwise print the address.
          Effect.map(() => "found"),
          Effect.catch((error) => Effect.succeed(typeof error === "object" && error !== null && "_tag" in error ? String(error._tag) : "error")),
          Effect.tap(() => Effect.sleep("2 seconds"))
        ))
      // The register lists these addresses, so each reaches Borsele's result page, whose redirect must read as "not found".
      assert.deepStrictEqual(outcomes, ["AddressNotFound", "AddressNotFound", "AddressNotFound", "AddressNotFound"])
    }).pipe(Effect.provide(Layer.merge(sdk, http))), 90_000)
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: Borsele's own answers", () => {
  it.live("a number that does not exist, and a letter that does not exist, are AddressNotFound; so is an addition", () =>
    Effect.gen(function*() {
      const [borsele] = Registry.entries
      const c = toCollector(borsele, yield* ICalendar)
      const sampled = yield* LiveSample.someAddress({ code: "0654" })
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

/** The year Goes had not published when it was left out (see VERIFICATION.md). */
const GOES_MISSING_YEAR = 2027

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: left out until published", () => {
  it.live(`Goes: not due until its result pages link ${GOES_MISSING_YEAR}`, () =>
    Effect.gen(function*() {
      const client = yield* HttpClient.HttpClient
      // Plain homes only (Goes's page path is postcode and number), drawn until there are three. Counts only.
      const drawn = yield* LiveSample.randomAddresses({ code: "0664" }, 9)
      const plain = drawn.filter((s) => !s.hasSuffix).slice(0, 3)
      // Each home is published (its page links the year), notYet (a 200 page that links this year's file but not
      // that one) or unjudged (anything else: an error, a redirect, a page that links neither). Only notYet passes.
      const verdicts = yield* Effect.forEach(plain, (s) =>
        Effect.gen(function*() {
          const postCode = s.input.postCode.replace(/\s/g, "").toUpperCase()
          const path = `/${postCode}-${s.input.houseNumber}`
          const response = yield* client.get(`https://afvalkalender.goes.nl${path}.html`, {
            headers: { "User-Agent": "kliko-live-test (+https://github.com/nkootstra/kliko)" }
          }).pipe(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }))
          yield* Effect.sleep("1 second")
          if (response.status !== 200) return "unjudged"
          const html = yield* response.text
          if (html.includes(`href="/${GOES_MISSING_YEAR}${path}.ics"`)) return "published"
          return html.includes(`href="/${GOES_MISSING_YEAR - 1}${path}.ics"`) ? "notYet" : "unjudged"
        }).pipe(Effect.orElseSucceed(() => "unjudged")))
      const count = (v: string) => verdicts.filter((x) => x === v).length
      report({ code: "0664", watch: GOES_MISSING_YEAR, published: count("published"), notYet: count("notYet"), unjudged: count("unjudged") })
      assert.strictEqual(count("published"), 0, `due: Goes links ${GOES_MISSING_YEAR} calendar files; prove it (see .github/live-check.md)`)
      assert.isAtLeast(count("notYet"), 1, `could not judge: no sampled Goes page links ${GOES_MISSING_YEAR - 1} but not ${GOES_MISSING_YEAR}`)
    }).pipe(Effect.provide(http)), 90_000)
})
