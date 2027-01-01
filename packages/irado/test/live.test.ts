/**
 * Contract test against the real endpoint: the proof behind the registry, and
 * the canary for upstream drift. Skipped unless `KLIKO_LIVE=1`.
 *
 * For every served municipality it picks random addresses from PDOK at run
 * time, and as many again among the units with an addition (Irado's own
 * register lacks many of them), and asks the full stack (PDOK locator, the
 * Irado collectors) about them. Every sampled home's calendar is compared
 * with the month grid Irado's own website shows for it: the calendar form on
 * `www.irado.nl/afvalkalender`, or the municipality's own page where its
 * residents are sent there (`/capelle/afvalkalender`), one session per address
 * with its own cookie jar, read with this file's own parser and stream table,
 * sharing no code with the SDK. A unit Kliko cannot find is checked on the website too: the
 * website must not find it either.
 *
 * Addresses, session cookies and responses are never written down or logged:
 * only counts are, and the names of streams no rule covers.
 *
 * Irado publishes no rate limit; the test keeps to about one request a second.
 *
 *   KLIKO_LIVE=1 bun run test
 *   KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=8 bun run test           # more addresses per municipality
 *   KLIKO_LIVE=1 KLIKO_LIVE_REPORT=/tmp/irado.jsonl ...       # counts per municipality, one JSON line each
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Calendar, type Collector, PickupType, PlainDate, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import { Pdok } from "@kliko/pdok"
import { LiveOutcome, LiveRefusal, LiveSample } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import type * as Cookies from "effect/http/Cookies"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as Layer from "effect/Layer"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import * as TestClock from "effect/testing/TestClock"
import { collectors, Irado, Registry, toCollector } from "../src/index.ts"
import * as Redraw from "./redraw.ts"

const http = FetchHttpClient.layer
const sdk = Irado.layer.pipe(Layer.provide(http))

/** The full stack: PDOK routes, the Irado collectors answer. */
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
  | "noSchedule" // resolved; no bin at the door
  | "elsewhere" // resolved at another collector
  | "missedPlain" // not found, no letter or addition; the website does not find it either
  | "missedSuffix" // not found, with a letter or addition; the website does not find it either
  | "siteFindsKlikoMisses" // not found by Kliko, but the website shows a calendar for it
  | `failed:${string}` // anything else, by error tag, twice in a row

/** Stream names no rule maps, seen and accepted as "check with your collector". None so far. */
const KNOWN_UNMAPPED: ReadonlyArray<string> = []

/** The website's stream classes as Kliko names them: the oracle's own table, not the SDK's. */
const ORACLE_KEYS: Record<string, string> = { rest: "GREY", gft: "GREEN", papier: "PAPER" }

/** The path of Irado's calendar page: the general one, or the municipality's own where its residents are sent there. */
const PAGE = "/afvalkalender"
const PAGES: Record<string, string> = { "0502": "/capelle/afvalkalender" }
const SITE = "https://www.irado.nl"
const USER_AGENT = "kliko-irado-live-test (+https://github.com/nkootstra/kliko)"

const MONTHS = ["januari", "februari", "maart", "april", "mei", "juni", "juli", "augustus", "september", "oktober", "november", "december"]

/** The website answered in a way this test does not know: says what, never the page. */
class OracleError extends Schema.TaggedError<OracleError>()("OracleError", { what: Schema.String }) {}

/**
 * The website's month grid as `date|stream`: each slide is one month, headed by its Dutch name and
 * starting at the current month; a day cell of the month (`active`) lists its streams as
 * `pickup-part-<stream>`. Cells of the neighbouring months (`inactive`) are skipped. No slide at all
 * is the website not knowing the address.
 */
const readGrid = (html: string, today: string): Effect.Effect<{ readonly months: number; readonly days: ReadonlyArray<string> }, OracleError> =>
  Effect.gen(function*() {
    // The slides' container is `calendar-slides`: only `calendar-slide` (with or without state) is a month.
    const parts = html.split(/<div class="calendar-slide(?:\s[^"]*)?">/).slice(1)
    const slides = parts.filter((part) => part.includes("avk-cal-header"))
    if (parts.some((part) => !part.includes("avk-cal-header") && part.includes("day cal-cell"))) {
      return yield* new OracleError({ what: "a slide without a month has days" })
    }
    if (slides.length > 0 && slides.length < 13) {
      return yield* new OracleError({ what: "fewer than thirteen calendar months" })
    }
    const start = { year: Number(today.slice(0, 4)), month: Number(today.slice(5, 7)) }
    const read = yield* Effect.forEach(slides, (slide, index) => {
      const header = /avk-cal-header">\s*([a-z]+)\s*</.exec(slide)?.[1] ?? ""
      const month = MONTHS.indexOf(header) + 1
      const expected = ((start.month - 1 + index) % 12) + 1
      if (month !== expected) return Effect.fail(new OracleError({ what: `slide ${index + 1} is not the expected month` }))
      const year = start.year + Math.floor((start.month - 1 + index) / 12)
      const cells = slide.split(/<div class="day cal-cell /).slice(1).filter((cell) => cell.startsWith("active"))
      return Effect.succeed(cells.flatMap((cell) => {
        const dayNumber = /class="d-number">(\d{1,2})</.exec(cell)?.[1]
        if (dayNumber === undefined) return []
        const date = `${year}-${String(month).padStart(2, "0")}-${dayNumber.padStart(2, "0")}`
        return Array.from(cell.matchAll(/pickup-part pickup-part-([a-z]+) active/g), (m) => `${date}|${ORACLE_KEYS[m[1] ?? ""] ?? m[1]}`)
      }))
    })
    return { months: slides.length, days: Arr.dedupe(Arr.flatten(read)) }
  })

/**
 * The oracle: what Irado's own website shows for an address, from today. One session per address,
 * with its own cookie jar, never shared, stored or logged; redirects are not followed. The house
 * number suffix goes in the website's one field, spelled as its placeholder shows (`a-2`).
 */
const websiteDays = (input: LiveSample.Sampled["input"], today: string, path: string) =>
  Effect.gen(function*() {
    const jar = yield* Ref.make<ReadonlyArray<Cookies.Cookie>>([])
    const client = (yield* HttpClient.HttpClient).pipe(
      HttpClient.withCookiesRef(jar),
      HttpClient.mapRequest(HttpClientRequest.setHeader("User-Agent", USER_AGENT)),
      HttpClient.transformResponse(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }))
    )
    const page = yield* client.get(`${SITE}${path}`)
    if (page.status !== 200) return yield* new OracleError({ what: `form page HTTP ${page.status}` })
    const nonce = /name="wsa_calendar" value="([^"]+)"/.exec(yield* page.text)?.[1]
    if (nonce === undefined) return yield* new OracleError({ what: "no form token on the page" })
    yield* Effect.sleep("1 second")
    const postCode = input.postCode.replace(/\s/g, "").toUpperCase()
    const suffix = input.houseLetter !== "" && input.addition !== ""
      ? `${input.houseLetter}-${input.addition}`
      : `${input.houseLetter}${input.addition}`
    const answer = yield* client.execute(HttpClientRequest.post(`${SITE}${path}`).pipe(HttpClientRequest.bodyUrlParams({
      appointment_zipcode: postCode.slice(0, 4),
      appointment_zipcode_suffix: postCode.slice(4),
      appointment_housenumber: String(input.houseNumber),
      appointment_housenumber_suffix: suffix,
      wsa_calendar: nonce,
      _wp_http_referer: path
    })))
    if (answer.status !== 200) return yield* new OracleError({ what: `calendar HTTP ${answer.status}` })
    const grid = yield* readGrid(yield* answer.text, today)
    return { known: grid.months > 0, months: grid.months, days: Arr.filter(grid.days, (d) => d.slice(0, 10) >= today) }
  }).pipe(Effect.catchTags({ HttpClientError: (e) => Effect.fail(new OracleError({ what: `website ${e.reason._tag}` })) }))

// The grid covers whole months. Its last pickup can be weeks before its last displayed day.
const monthIndex = (day: string) => Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7))

const compareGrid = (
  today: string,
  to: string,
  site: { readonly months: number; readonly days: ReadonlyArray<string> },
  shown: ReadonlyArray<string>
) => {
  const end = monthIndex(today) + site.months
  const visible = Arr.filter(shown, (d) => monthIndex(d) < end)
  return {
    verdict: CoreTesting.compareDays(Arr.filter(site.days, (d) => d.slice(0, 10) <= to), visible),
    unverified: shown.length - visible.length
  }
}

describe("Irado website calendar comparison", () => {
  const last = "2028-01-31|GREEN"
  const later = "2028-02-01|PAPER"
  const compare = (days: string[], shown: string[], months = 13) =>
    compareGrid("2027-01-01", "2028-02-05", { months, days }, shown)

  it("counts only pairs after the final displayed month as unverified", () => {
    assert.deepStrictEqual(compare([last], [last, later]), { verdict: "same", unverified: 1 })
    assert.deepStrictEqual(compare([], [later]), { verdict: "same", unverified: 1 })
    assert.notStrictEqual(compare([last], [later]).verdict, "same")
    assert.notStrictEqual(compare([], [last, later]).verdict, "same")
    assert.notStrictEqual(compare([last], ["2028-01-31|PAPER"]).verdict, "same")
    assert.notStrictEqual(compare([], [later], 14).verdict, "same")
  })

  it("includes leap day and uses the grid even when the last month is empty", () => {
    const site = { months: 13, days: [] }
    const result = compareGrid("2027-02-15", "2028-03-21", site, ["2028-02-29|GREEN", "2028-03-01|GREEN"])
    assert.notStrictEqual(result.verdict, "same")
    assert.strictEqual(result.unverified, 1)
  })

  it.effect("rejects a shortened grid but preserves the unknown address response", () =>
    Effect.gen(function*() {
      const slide = (month: string) => `<div class="calendar-slide"><div class="avk-cal-header">${month}</div></div>`
      const year = MONTHS.map(slide).join("")
      const error = yield* Effect.flip(readGrid(year, "2027-01-01"))
      assert.strictEqual(error.what, "fewer than thirteen calendar months")
      const wrong = yield* Effect.flip(readGrid(year + slide("februari"), "2027-01-01"))
      assert.strictEqual(wrong.what, "slide 13 is not the expected month")
      const grid = yield* readGrid(year + slide("januari"), "2027-01-01")
      assert.strictEqual(grid.months, 13)
      assert.strictEqual((yield* readGrid("", "2027-01-01")).months, 0)
    }))
})

interface Tallies {
  readonly seen: Array<string>
  readonly fidelity: Array<ReturnType<typeof compareGrid>>
  readonly months: Array<number>
  /** Homes Kliko answers with no pickups, by whether the website's calendar is empty too. */
  readonly empty: Array<"emptyOnBoth" | "emptyInKlikoOnly">
  /** For each home: the kerbside types that stop while another goes on (`CoreTesting.stoppedTypes`). */
  readonly stopped: Array<ReadonlyArray<string>>
  /** For each home Kliko found, the streams it dates (Kliko's names) and the streams the website dates (the oracle's). */
  readonly streams: Array<{ readonly kliko: ReadonlyArray<string>; readonly website: ReadonlyArray<string> }>
}

const classify = (collectorId: string, sampled: LiveSample.Sampled, tallies: Tallies, path: string) =>
  Effect.gen(function*() {
    const calendar = yield* Calendar.Calendar
    const today = yield* PlainDate.today()
    const resolved = yield* Effect.result(calendar.resolve(sampled.input))
    if (resolved._tag === "Failure") {
      const error = resolved.failure
      if (error._tag !== "AddressNotFound" && error._tag !== "AmbiguousAddress") return yield* Effect.fail(error)
      // Kliko says "not found": the website must not show a calendar either.
      const site = yield* websiteDays(sampled.input, today, path)
      if (site.known) return "siteFindsKlikoMisses" satisfies Outcome
      return (sampled.hasSuffix ? "missedSuffix" : "missedPlain") satisfies Outcome
    }
    const at = resolved.success
    if (at.collector.id !== collectorId) return "elsewhere" satisfies Outcome
    const to = PlainDate.addDays(today, 400)
    const pickups = yield* calendar.pickups(at, { from: today, to })
    // Every day and stream the website shows, and no other.
    const shown = Arr.dedupe(Arr.map(pickups, (p) => `${p.date}|${PickupType.key(p.type)}`))
    const site = yield* websiteDays(sampled.input, today, path)
    if (!site.known) return yield* new OracleError({ what: "the website does not know an address Kliko found" })
    tallies.months.push(site.months)
    if (shown.length === 0) tallies.empty.push(site.days.length === 0 ? "emptyOnBoth" : "emptyInKlikoOnly")
    tallies.fidelity.push(compareGrid(today, to, site, shown))
    tallies.streams.push({ kliko: Arr.dedupe(Arr.map(shown, (d) => d.slice(11))), website: Arr.dedupe(Arr.map(site.days, (d) => d.slice(11))) })
    tallies.seen.push(...Arr.map(Arr.filter(pickups, (p) => PickupType.PickupType.guards.Unknown(p.type)), (p) => PickupType.key(p.type)))
    const regular = Arr.filter(pickups, (p) => !PickupType.PickupType.guards.Unknown(p.type))
    if (regular.length === 0) return "noSchedule" satisfies Outcome
    // In December, next year must be published: a pickup after January. The rest of the year the
    // calendar must still run ahead (a pickup more than two weeks out).
    // A dated switch moves the bar to this collector's own window in the municipality (see `reach`).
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

/** Two requests to the endpoint and two to the website per address, a second apart at least. */
const PACE = "3 seconds"

/**
 * Set by Irado's first HTTP 403 or 429 in this file, from its endpoint or its website: nothing after it is asked
 * (`LiveRefusal`). Irado never answers either for one address: an unknown address is a 200 with `{"valid":false}`
 * (README, "The endpoint"; the SDK accepts nothing but a 200), and a 403 is a block of the whole client
 * (`.github/live-check.md`, "Every Irado test fails with … HTTP 403").
 * Also set once three lookups in a row fail on `network` or `timeout` (`LiveRefusal.UNREACHABLE_AFTER`): the rest of
 * the file is stopped as unreachable, an outage, instead of each test running to its limit.
 */
const latch = LiveRefusal.makeLatch("Irado")

/** Homes per stream name (names and counts only): how many sampled homes have at least one day of it. */
const homesPerStream = (lists: ReadonlyArray<ReadonlyArray<string>>): Record<string, number> =>
  Object.fromEntries(Arr.map(Arr.dedupe(Arr.flatten(lists)).sort(), (name) => [name, Arr.filter(lists, (l) => l.includes(name)).length]))

/**
 * Asks about `samples` random addresses in an area, one at a time; returns counts only. Where `Redraw.CAP` applies
 * (`redraw`), and none of those homes has next year's days nor fails the night, it draws one more random home at a
 * time, compared like the others, until one has them or the cap is reached (see `redraw.ts`).
 */
const sample = (collectorId: string, area: LiveSample.Area, samples: number, redraw = false) =>
  Effect.gen(function*() {
    const tallies: Tallies = { seen: [], fidelity: [], months: [], empty: [], stopped: [], streams: [] }
    // The homes whose first try failed and second answered (`retryFailedOnce`), redrawn homes included.
    const flaky: Array<string> = []
    const path = PAGES[area.code] ?? PAGE
    /** One home through Kliko and the website, as the redraw sees it: its outcome, and whether it kept every rule. */
    const ask = (s: LiveSample.Sampled) =>
      Effect.gen(function*() {
        const before = { fidelity: tallies.fidelity.length, empty: tallies.empty.length, seen: tallies.seen.length }
        // After a 403 or 429, or once unreachable, a home is neither asked again nor followed by others: each later one is stopped, unasked.
        const retried = yield* latch.ask(classify(collectorId, s, tallies, path)).pipe(
          Effect.tap(() => latch.halted() ? Effect.void : Effect.sleep(PACE))
        )
        flaky.push(...CoreTesting.flakyOf([retried]))
        const outcome = retried.outcome
        const faithful = tallies.fidelity.slice(before.fidelity).every((f) => f.verdict === "same") &&
          tallies.empty.slice(before.empty).every((e) => e === "emptyOnBoth") &&
          Arr.difference(tallies.seen.slice(before.seen), KNOWN_UNMAPPED).length === 0
        return { outcome, faithful }
      })
    const sampled = yield* LiveSample.randomAddresses(area, samples)
    const first = yield* Effect.forEach(sampled, ask)
    const redrawn = !redraw
      ? undefined
      : yield* Redraw.forNight(
        area.code,
        first,
        Effect.map(
          Effect.flatMap(LiveSample.randomAddresses(area, 1), (drawn) => Effect.forEach(drawn, ask)),
          (homes): { readonly outcome: Outcome; readonly faithful: boolean } => homes[0] ?? { outcome: "failed:no home drawn", faithful: false }
        )
      )
    const outcomes: ReadonlyArray<Outcome> = Arr.map([...first, ...(redrawn?.homes ?? [])], (h) => h.outcome)
    return {
      tried: outcomes.length,
      withSuffix: Arr.filter(sampled, (x) => x.hasSuffix).length,
      // Where the redraw applies, its cap, on every night. Then, on a night it ran, the homes it added (`withSuffix` counts the
      // night's own sample only) and why it stopped, from which the nightly summary says "redraw needed" (`scripts/live-signals.ts`).
      ...(redraw && Redraw.CAP[area.code] !== undefined ? { redrawCap: Redraw.CAP[area.code] } : {}),
      ...(redrawn === undefined ? {} : { redrawn: redrawn.homes.length, redrawStop: redrawn.stop }),
      nextYear: count(outcomes, "nextYear"),
      thisYearOnly: count(outcomes, "thisYearOnly"),
      stoppedTypes: CoreTesting.countStopped(tallies.stopped),
      noSchedule: count(outcomes, "noSchedule"),
      elsewhere: count(outcomes, "elsewhere"),
      missedPlain: count(outcomes, "missedPlain"),
      missedSuffix: count(outcomes, "missedSuffix"),
      siteFindsKlikoMisses: count(outcomes, "siteFindsKlikoMisses"),
      emptyOnBoth: Arr.filter(tallies.empty, (e) => e === "emptyOnBoth").length,
      emptyInKlikoOnly: Arr.filter(tallies.empty, (e) => e === "emptyInKlikoOnly").length,
      failed: Arr.filter(outcomes, (o) => o.startsWith("failed:")),
      flaky,
      unknownTypes: Arr.dedupe(tallies.seen),
      websiteMonths: Arr.dedupe(tallies.months),
      unverifiedPairs: tallies.fidelity.reduce((sum, f) => sum + f.unverified, 0),
      sameDaysAsWebsite: Arr.filter(tallies.fidelity, (f) => f.verdict === "same").length,
      differentDays: Arr.filter(Arr.map(tallies.fidelity, (f) => f.verdict), (v) => v !== "same"),
      klikoStreams: homesPerStream(Arr.map(tallies.streams, (s) => s.kliko)),
      websiteStreams: homesPerStream(Arr.map(tallies.streams, (s) => s.website))
    }
  })

const timeoutFor = (samples: number) => 120_000 + samples * 30_000
const SAMPLES = Number(process.env["KLIKO_LIVE_SAMPLES"] ?? "4")

/** Counts only: one JSON line per municipality and stratum, for VERIFICATION.md and the nightly summary. */
const report = (line: Record<string, unknown>) => LiveSample.report({ entry: "irado", ...line })

type Tally = Effect.Success<ReturnType<typeof sample>>

/** What every stratum must show: nothing failed, the website's days exactly, nothing the website finds and Kliko misses. */
const faithful = (tally: Tally) => {
  assert.deepStrictEqual(tally.failed, [], "no lookup failed")
  assert.deepStrictEqual(tally.differentDays, [], "Kliko shows exactly the days and streams Irado's website shows")
  assert.strictEqual(tally.siteFindsKlikoMisses, 0, "no address the website finds is 'not found' in Kliko")
  assert.strictEqual(tally.emptyInKlikoOnly, 0, "every home Kliko answers 'no kerbside pickups' has an empty calendar on the website too")
  assert.strictEqual(tally.elsewhere, 0, "no address resolves at another collector")
  assert.strictEqual(tally.thisYearOnly, 0, "no address has pickups this year but none next year")
  // An unmapped stream is "check with your collector": a new one must be looked at, not passed quietly.
  assert.deepStrictEqual(Arr.difference(tally.unknownTypes, KNOWN_UNMAPPED), [], "every stream Irado dates is mapped or known")
}

const served = Arr.flatMap(Registry.entries, (entry) => Arr.map(entry.served, (municipality) => ({ collector: entry.id, municipality })))

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: every served municipality", () => {
  it.live.each(served)("$collector: $municipality.name", ({ collector, municipality }) =>
    Effect.gen(function*() {
      const tally = yield* sample(collector, { code: municipality.code }, yield* LiveSample.samplesWanted, true)
      report({ code: municipality.code, ...tally })
      faithful(tally)
      assert.isAbove(
        tally.nextYear,
        0,
        tally.redrawStop === "cap"
          ? `no home with next year's pickups in ${tally.tried} random homes, the redraw's cap (see redraw.ts)`
          : "random addresses here resolve with next year's pickups"
      )
    }).pipe(Effect.provide(stack)), timeoutFor(Math.max(SAMPLES, ...Object.values(Redraw.CAP)))) // each case's limit: the largest redraw's
})

/** Units with an addition, which Irado's register often lacks: counted apart, and held to the website's answer. */
describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: units with an addition", () => {
  it.live.each(served)("$collector: $municipality.name, units", ({ collector, municipality }) =>
    Effect.gen(function*() {
      const area = { code: municipality.code, filter: "huisnummertoevoeging:[* TO *]" }
      const tally = yield* sample(collector, area, yield* LiveSample.samplesWanted)
      report({ code: municipality.code, stratum: "units with an addition", ...tally })
      faithful(tally)
    }).pipe(Effect.provide(stack)), timeoutFor(SAMPLES))
})

const checkNeighbour = (collector: Collector.WasteCollector, query: Address.AddressQuery) =>
  Effect.gen(function*() {
    const [address] = yield* collector.findAddresses(query)
    // Irado keeps the lookup's calendar in memory for 30 seconds.
    const from = yield* PlainDate.today()
    const schedules = yield* collector.schedules({ addressId: address.id, from, to: PlainDate.addDays(from, 400) })
    return schedules.length > 0 ? "found with dates" : "found without dates"
  }).pipe(Effect.catch((error) => Effect.succeed(error._tag === "CollectorUnavailable" ? LiveOutcome.failed(error) : error._tag)))

it.effect("distinguishes a neighbour with an empty calendar from a dated one and a refusal", () =>
  Effect.gen(function*() {
    yield* TestClock.setTime(Date.UTC(2026, 11, 14, 9))
    const collector = toCollector(Registry.entries[0], yield* Irado)
    const outcomes = yield* Effect.forEach([1, 2, 3], (houseNumber) =>
      Effect.flatMap(Address.toQuery({ postCode: "0000ZZ", houseNumber }), (query) => checkNeighbour(collector, query)))
    assert.deepStrictEqual(outcomes, ["found with dates", "AddressNotFound", "found without dates"])
  }).pipe(Effect.provide(Irado.layerTest())))

/** Neighbours Irado does not collect for: its endpoint must not know their addresses. */
const NEIGHBOURS = [{ code: "0599", name: "Rotterdam" }, { code: "0556", name: "Maassluis" }, { code: "1992", name: "Voorne aan Zee" }]

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: neighbours and Voorne aan Zee never reach Irado", () => {
  it.live.each(NEIGHBOURS)("$name is not Irado's", ({ code }) =>
    Effect.gen(function*() {
      const [entry] = Registry.entries
      const collector = toCollector(entry, yield* Irado)
      const outcomes = yield* Effect.forEach(Arr.makeBy(4, () => code), (c) =>
        LiveSample.someAddress({ code: c }).pipe(
          Effect.flatMap((s) => Effect.orDie(Address.toQuery(s.input))),
          Effect.flatMap((query) => latch.guard(checkNeighbour(collector, query))),
          Effect.tap(() => latch.halted() ? Effect.void : Effect.sleep("2 seconds"))
        ))
      report({
        code,
        stratum: "neighbour",
        notFound: Arr.filter(outcomes, (o) => o === "AddressNotFound").length,
        tried: outcomes.length,
        failed: Arr.filter(outcomes, (o) => o !== "AddressNotFound")
      })
      assert.deepStrictEqual(outcomes, ["AddressNotFound", "AddressNotFound", "AddressNotFound", "AddressNotFound"])
    }).pipe(Effect.provide(Layer.merge(sdk, http))), 90_000)
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: Irado's own answers", () => {
  const collector = Effect.map(Effect.service(Irado), (api) => toCollector(Registry.entries[0], api))

  it.live("a house number that does not exist, and a unit that does not exist, are AddressNotFound", () =>
    Effect.gen(function*() {
      const sampled = yield* LiveSample.someAddress({ code: "0606" }) // Schiedam
      const c = yield* collector
      // No real address has the number 99999 or the addition ZZ9: Irado must not answer for either.
      const outcomes = yield* Effect.forEach([{ houseNumber: "99999" }, { houseNumber: sampled.input.houseNumber, addition: "ZZ9" }], (input) =>
        Effect.orDie(Address.toQuery({ postCode: sampled.input.postCode, ...input })).pipe(
          Effect.flatMap((query) =>
            latch.guard(c.findAddresses(query).pipe(
              Effect.map(() => "found"),
              Effect.catch((e) => Effect.succeed(e._tag === "CollectorUnavailable" ? LiveOutcome.failed(e) : e._tag))
            ))),
          Effect.tap(() => latch.halted() ? Effect.void : Effect.sleep("1 second"))
        ))
      assert.deepStrictEqual(outcomes, ["AddressNotFound", "AddressNotFound"])
    }).pipe(Effect.provide(Layer.merge(sdk, http))), 30_000)
})
