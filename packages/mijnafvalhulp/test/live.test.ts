/**
 * Contract test against the real site: the proof behind the registry and the
 * canary for upstream drift. Skipped unless `KLIKO_LIVE=1`.
 *
 * For every served municipality it picks random addresses from PDOK at run
 * time and asks the full stack (PDOK locator, the Afvalhulp collector) about
 * them. Addresses are never written down or logged: only counts are, and
 * Afvalhulp's own names for products no rule covers. Every request waits a
 * second first, so the site sees at most about one request a second.
 *
 * The oracle is the address's calendar file, the one Afvalhulp's calendar
 * page offers residents to add to their own calendar: another format than
 * the Livewire snapshot the SDK reads, found and read here with nothing of
 * the SDK's, in its own session. Its URL opens the file without a session,
 * so it is a capability: it is held in memory for one comparison and never
 * logged, written or kept. Every day Kliko shows must be in the file under
 * the product's name, and no other: that checks the product rules too. Its
 * limit: it is the same platform, not a second source.
 *
 *   KLIKO_LIVE=1 bun run test
 *   KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=12 bun run test             # more addresses per municipality
 *   KLIKO_LIVE=1 KLIKO_LIVE_REPORT=/tmp/afvalhulp.jsonl ...      # counts per municipality, one JSON line each
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Calendar, PickupType, PlainDate, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import { Pdok } from "@kliko/pdok"
import { LiveOutcome, LiveSample } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import type * as Cookies from "effect/http/Cookies"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Ref from "effect/Ref"
import { MijnAfvalhulp, Registry, toCollector } from "../src/index.ts"
import { allowanceVerdict, diagnosable, isNoCalendar } from "./allowance.ts"
import * as Limits from "./liveLimits.ts"
import { headingUnit, pageDays, whereItDiffers } from "./oracle.ts"
import { outage } from "./outage.ts"

/** Every request waits a second first. */
const http = Layer.effect(
  HttpClient.HttpClient,
  Effect.map(Effect.service(HttpClient.HttpClient), (client) => client.pipe(HttpClient.tapRequest(() => Effect.sleep("1 second"))))
).pipe(Layer.provide(FetchHttpClient.layer))
const sdk = MijnAfvalhulp.layer.pipe(Layer.provide(Pdok.layerRegister()), Layer.provide(http))

const stackFor = (entry: Registry.Entry) =>
  Calendar.layer(Effect.map(Effect.service(MijnAfvalhulp), (api) => Arr.of(toCollector(entry, api)))).pipe(
    Layer.provide(ResponseCache.layerNone),
    Layer.provide(Pdok.layer().pipe(Layer.provide(http))),
    Layer.provideMerge(sdk),
    Layer.provideMerge(http)
  )

type Outcome =
  | "nextYear" // resolved at Afvalhulp; container pickups past the reach (see `CoreTesting.reach`)
  | "thisYearOnly" // resolved at Afvalhulp; pickups, but none next calendar year
  | "noSchedule" // resolved at Afvalhulp; no kerbside collections
  | "elsewhere" // resolved at another collector
  | "missedPlain" // not found, no letter or addition
  | "missedSuffix" // not found, with a letter or addition
  | "notListedPlain" // a real address Afvalhulp does not list, no letter or addition
  | "notListedSuffix" // a real address Afvalhulp does not list, with a letter or addition
  | `noCalendar:${string}` // accepted, then Afvalhulp's other page in place of the calendar, again 30 s later (`allowance.ts`); its shape
  | `failed:${string}`

/** The containers: only these prove a household calendar. */
const CONTAINERS: ReadonlyArray<string> = ["GREY", "GREEN", "PAPER", "PACKAGES", "GREY_PACKAGES"]

/** Products no rule maps, seen and accepted as "check with your collector" (see VERIFICATION.md). */
const KNOWN_UNMAPPED: ReadonlyArray<string> = []

const HOST = "https://mijn.afvalhulp.nl"

/**
 * The oracle: `product|day` for every event in the address's calendar file,
 * between two dates. Its own session, its own reading of the form and the
 * page, nothing of the SDK's. Fails on anything it does not understand.
 */
const fileDays = (id: string, from: string, to: string) =>
  Effect.gen(function*() {
    const [postCode = "", houseNumber = "", suffix = ""] = id.split(":")
    const jar = yield* Ref.make<ReadonlyArray<Cookies.Cookie>>([])
    const client = (yield* HttpClient.HttpClient).pipe(
      HttpClient.withCookiesRef(jar),
      HttpClient.transformResponse(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" })),
      HttpClient.transformResponse(Effect.provideService(HttpClient.TracerDisabledWhen, () => true))
    )
    const form = yield* Effect.flatMap(client.get(`${HOST}/postcode`), (r) => r.text)
    const token = /name="_token"\s+value="([^"]+)"/.exec(form)?.[1]
    assert.isDefined(token, "the form has a token")
    const answer = yield* HttpClientRequest.post(`${HOST}/postcode`).pipe(
      HttpClientRequest.bodyUrlParams({ _token: token ?? "", postcode: postCode, housenumber: houseNumber, addition: suffix }),
      client.execute
    )
    assert.strictEqual(answer.status, 302, "the form answers with a redirect")
    assert.match(answer.headers["location"] ?? "", /^https:\/\/mijn\.afvalhulp\.nl\/?$/, "the form accepts the address")
    const page = yield* Effect.flatMap(client.get(`${HOST}/pickup-schedule`), (r) => r.text)
    // The oracle compares the unit it asked for, or nothing: a class only, never the heading.
    assert.strictEqual(headingUnit(page, { postCode, houseNumber, suffix }), "same", "the oracle's page names the unit asked for")
    // Held in memory for this comparison only: it opens the file without a session.
    const links = Arr.dedupe(Arr.map(Arr.fromIterable(page.matchAll(/https:\/\/mijn\.afvalhulp\.nl\/api\/v1\/ical\/[0-9a-f-]{36}\/calendar\.ics/g)), (m) => m[0]))
    assert.strictEqual(links.length, 1, "the page links one calendar file")
    const response = yield* client.get(links[0] ?? "")
    assert.strictEqual(response.status, 200, "the file answers")
    assert.match(response.headers["content-type"] ?? "", /^text\/calendar/, "the file is a calendar")
    const file = (yield* response.text).replace(/\r?\n[ \t]/g, "")
    const lines = file.split(/\r?\n/)
    assert.isFalse(Arr.some(lines, (l) => /^(RRULE|EXDATE|RDATE)[:;]/.test(l)), "the file lists every day")
    const events = Arr.map(file.split("BEGIN:VEVENT").slice(1), (event) => {
      const start = /\nDTSTART(;[^:\r\n]*)?:(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z?))?\r?\n/.exec(event)
      const summary = /\nSUMMARY:(.*?)\r?\n/.exec(event)
      assert.isNotNull(start, "every event has a start")
      assert.isNotNull(summary, "every event says what is collected")
      const [, params = "", y = "", mo = "", d = "", h, mi, sec, utc] = start ?? []
      // A time in UTC is a day in Amsterdam; a floating or Amsterdam time is that day already.
      assert.isTrue(utc === "Z" || params === "" || /^;(VALUE=DATE|TZID=Europe\/Amsterdam)$/.test(params), "every start is a day in Amsterdam")
      const day = utc === "Z"
        ? PlainDate.fromDateTime(
          DateTime.makeUnsafe(Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(sec))),
          PlainDate.amsterdam()
        )
        : `${y}-${mo}-${d}`
      const name = (summary?.[1] ?? "").replace(/\\,/g, ",").replace(/ ophaal$/, "")
      return `${name}|${day}`
    })
    // The file runs a few days into the year after the last one the page offers (December 2026: a
    // PMD+ day in January 2028). Compared through 31 December of the last year with December days,
    // as the page publishes whole years; the days past it are counted, never compared.
    const decembers = Arr.filter(events, (e) => (e.split("|")[1] ?? "").slice(5, 7) === "12")
    const through = Arr.match(Arr.sort(Arr.map(decembers, (e) => (e.split("|")[1] ?? "").slice(0, 4)), Order.String), {
      onEmpty: () => to,
      onNonEmpty: (years) => `${Arr.lastNonEmpty(years)}-12-31` < to ? `${Arr.lastNonEmpty(years)}-12-31` : to
    })
    const inRange = (e: string) => (e.split("|")[1] ?? "") >= from && (e.split("|")[1] ?? "") <= through
    return {
      days: Arr.dedupe(Arr.sort(Arr.filter(events, inRange), Order.String)),
      // The same session's page, read without the SDK, over the same days: to tell where a difference is.
      paged: Option.map(Option.fromNullishOr(pageDays(page)), Arr.filter(inRange)),
      through,
      ahead: Arr.filter(events, (e) => (e.split("|")[1] ?? "") > through && (e.split("|")[1] ?? "") <= to).length
    }
  })

/** Masks a text to its shape: letters `a`, digits `9`, the rest kept; at most 80 characters. */
const shapeOf = (text: string) => text.replace(/\p{L}/gu, "a").replace(/\d/g, "9").replace(/\s+/g, " ").trim().slice(0, 80)

/** Where a redirect goes, as a class: never the URL. */
const locationClass = (location: string | undefined) =>
  location === undefined ? "none"
  : /^https:\/\/mijn\.afvalhulp\.nl\/?$/.test(location) ? "root"
  : /^https:\/\/mijn\.afvalhulp\.nl\/postcode$/.test(location) ? "postcode"
  : location.startsWith(HOST) ? `same-host:${shapeOf(new URL(location).pathname)}`
  : "other-host"

/** Words of Afvalhulp's own pages, to tell which page came instead of the calendar. Fixed: no address can be among them. */
const PAGE_WORDS: ReadonlyArray<string> = [
  "Ledigingsschema",
  "Terneuzen",
  "geen ophaaldagen",
  "Ophaalmomenten",
  "Ophaal momenten",
  "verzamelcontainer",
  "ondergrondse",
  "Scheidingsinformatie",
  "Meldingen",
  "Kies",
  "niet beschikbaar",
  "niet vinden",
  "calendar.ics",
  "pickup-schedule"
]

/**
 * For a lookup whose calendar page could not be read: the shape of what
 * `/pickup-schedule` answers in a new session of the test's own (status,
 * content type, body length, masked title, redirect class), never the body,
 * the address or a URL.
 */
const pageShape = (input: LiveSample.Sampled["input"]) =>
  Effect.gen(function*() {
    const jar = yield* Ref.make<ReadonlyArray<Cookies.Cookie>>([])
    const client = (yield* HttpClient.HttpClient).pipe(
      HttpClient.withCookiesRef(jar),
      HttpClient.transformResponse(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" })),
      HttpClient.transformResponse(Effect.provideService(HttpClient.TracerDisabledWhen, () => true))
    )
    const form = yield* Effect.flatMap(client.get(`${HOST}/postcode`), (r) => r.text)
    const token = /name="_token"\s+value="([^"]+)"/.exec(form)?.[1] ?? ""
    const answer = yield* HttpClientRequest.post(`${HOST}/postcode`).pipe(
      HttpClientRequest.bodyUrlParams({
        _token: token,
        postcode: input.postCode,
        housenumber: String(input.houseNumber),
        addition: `${input.houseLetter}${input.addition}`.toUpperCase()
      }),
      client.execute
    )
    const page = yield* client.get(`${HOST}/pickup-schedule`)
    const body = yield* page.text
    const title = /<title>([^<]*)<\/title>/i.exec(body)?.[1]
    return [
      `submit ${answer.status} ${locationClass(answer.headers["location"])}`,
      `page ${page.status} ${locationClass(page.headers["location"])}`,
      (page.headers["content-type"] ?? "none").split(";")[0],
      `${body.length} chars`,
      `title "${title === undefined ? "(none)" : shapeOf(title)}"`,
      body.includes("betrekking op het adres") ? "heading" : "no heading",
      body.includes("wire:snapshot") ? "livewire" : "no livewire",
      // Afvalhulp's own component names, and which of a fixed list of its words the page has: never other text.
      `components ${Arr.dedupe(Arr.map(Arr.fromIterable(body.matchAll(/&quot;name&quot;:&quot;([a-z.-]+)&quot;/g)), (m) => m[1] ?? "")).join("|")}`,
      `words ${Arr.filter(PAGE_WORDS, (w) => body.includes(w)).join("|")}`
    ].join(", ")
  })

const classify = (
  entry: Registry.Entry,
  sampled: LiveSample.Sampled,
  seen: Array<string>,
  fidelity: Array<string>,
  unmatched: Array<string>,
  ahead: Array<number>,
  extraAhead: Array<number>,
  stopped: Array<ReadonlyArray<string>>,
  api: MijnAfvalhulp["Service"]
) =>
  Effect.gen(function*() {
    const calendar = yield* Calendar.Calendar
    const today = yield* PlainDate.today()
    const at = yield* calendar.resolve(sampled.input)
    if (at.collector.id !== entry.id) return "elsewhere" satisfies Outcome
    const to = PlainDate.addDays(today, 400)
    const all = yield* calendar.pickups(at, { from: CoreTesting.lookBack(today), to })
    const pickups = Arr.filter(all, (p) => p.date >= today)
    /** The product name for a type: the entry's own table read backwards, or the name already shown. */
    const productOf = (type: PickupType.PickupType) =>
      Option.getOrElse(
        Option.map(Arr.findFirst(Object.entries(entry.products), ([, key]) => key === PickupType.key(type)), ([product]) => product),
        () => PickupType.key(type)
      )
    const file = yield* fileDays(at.address.id, today, to)
    ahead.push(file.ahead)
    const filed = file.days
    const shown = Arr.dedupe(Arr.sort(
      Arr.map(Arr.filter(pickups, (p) => p.date <= file.through), (p) => `${productOf(p.type)}|${p.date}`),
      Order.String
    ))
    // Kliko never shows a day past the last year the file holds to December.
    extraAhead.push(Arr.filter(pickups, (p) => p.date > file.through).length)
    const compared = CoreTesting.compareDays(filed, shown)
    // A difference says where it is (classes and counts only): page against file, Kliko against page.
    fidelity.push(
      compared === "same" ? compared : `${compared} [${whereItDiffers({ shown, filed, paged: Option.getOrUndefined(file.paged) })}]`
    )
    // Names only, never days: which file names Kliko showed under another name, and which it invented.
    const names = (pairs: ReadonlyArray<string>) => Arr.dedupe(Arr.map(pairs, (p) => p.split("|")[0] ?? ""))
    unmatched.push(
      ...Arr.map(Arr.difference(names(filed), names(shown)), (n) => `file:${n}`),
      ...Arr.map(Arr.difference(names(shown), names(filed)), (n) => `kliko:${n}`),
      // A day that differs, as its name and year only.
      ...Arr.map(Arr.difference(shown, filed), (p) => `extra:${p.slice(0, p.indexOf("|") + 5)}`),
      ...Arr.map(Arr.difference(filed, shown), (p) => `missing:${p.slice(0, p.indexOf("|") + 5)}`)
    )
    seen.push(...Arr.map(Arr.filter(pickups, (p) => PickupType.PickupType.guards.Unknown(p.type)), (p) => PickupType.key(p.type)))
    // The days just past count too: a home whose bins stopped then is "this year only", not a home without bins.
    const containers = Arr.filter(all, (p) => Arr.contains(CONTAINERS, PickupType.key(p.type)))
    // A dated switch moves the bar to this collector's own window in the municipality (see `reach`).
    stopped.push(CoreTesting.stoppedTypes(containers, today, CoreTesting.windowAt(calendar.collectors, at)))
    return CoreTesting.calendarOf(containers, today, CoreTesting.windowAt(calendar.collectors, at)) satisfies Outcome
  }).pipe(
    Effect.catch((error): Effect.Effect<Outcome, never, Calendar.Calendar | HttpClient.HttpClient> => {
      if (error._tag === "CollectorUnavailable" && diagnosable(error)) {
        // Diagnosis, shapes only: what the page is in a new session of the test's own, and the
        // SDK's own fixed issue in a new session now and again 30 seconds later (transient or not).
        // A lookup: it always asks Afvalhulp, never a calendar the SDK kept (`operations/answers.ts`).
        // A page it reads may be kept, but the retry's own lookup drops it first, so the retry's
        // calendar never reads days kept here.
        const issue = Effect.flatMap(Effect.orDie(Address.toQuery(sampled.input)), api.findAddresses).pipe(
          Effect.as("found"),
          Effect.catch((e) => Effect.succeed("issue" in e ? e.issue : e._tag))
        )
        return Effect.gen(function*() {
          const shape = yield* pageShape(sampled.input).pipe(Effect.catch((e) => Effect.succeed(`shape failed: ${e._tag}`)))
          const now = yield* issue
          yield* Effect.sleep("30 seconds")
          const later = yield* issue
          // Afvalhulp's other page both times: a home without a calendar, judged by the allowance.
          if (isNoCalendar({ now, later })) return `noCalendar:${shape}` satisfies Outcome
          return `${LiveOutcome.failed(error)} [${shape}; now: ${now}; 30 s later: ${later}]` satisfies Outcome
        })
      }
      if (error._tag === "CollectorUnavailable") {
        // The SDK's own wording of where the answer broke: fixed text, never response content.
        return Effect.flatMap(Effect.orDie(Address.toQuery(sampled.input)), api.findAddresses).pipe(
          Effect.map(() => LiveOutcome.failed(error)),
          Effect.catch((e) => Effect.succeed(`${LiveOutcome.failed(error)} (${"issue" in e ? e.issue : e._tag})`)),
          Effect.map((o): Outcome => `failed:${o.slice("failed:".length)}`)
        )
      }
      const missed: Outcome = sampled.hasSuffix ? "missedSuffix" : "missedPlain"
      const notListed: Outcome = sampled.hasSuffix ? "notListedSuffix" : "notListedPlain"
      return Effect.succeed<Outcome>(
        error._tag === "NotListed" ? notListed
        : error._tag === "AddressNotFound" || error._tag === "AmbiguousAddress" ? missed
        : `failed:${error._tag}`
      )
    }),
    // An assertion in the oracle is a defect: counted by its own message, never the address.
    Effect.catchDefect((defect): Effect.Effect<Outcome> =>
      Effect.succeed<Outcome>(`failed:oracle ${defect instanceof Error ? defect.message.split(": expected")[0] ?? "" : "defect"}`))
  )

const count = (outcomes: ReadonlyArray<Outcome>, outcome: Outcome) => Arr.filter(outcomes, (o) => o === outcome).length

/**
 * Asks about `samples` random addresses in an area; returns counts only. `progress` gets the counts of the homes
 * judged so far after each one (`LiveSample.judgeEach`), so a first sample cut off still says how far it got.
 */
const sample = (entry: Registry.Entry, area: LiveSample.Area, samples: number, progress: (sofar: Tally) => void = () => {}) =>
  Effect.gen(function*() {
    const seen: Array<string> = []
    const fidelity: Array<string> = []
    const unmatched: Array<string> = []
    const ahead: Array<number> = []
    const extraAhead: Array<number> = []
    const stopped: Array<ReadonlyArray<string>> = []
    const api = yield* MijnAfvalhulp
    // The shared sampler: a failed or empty draw is drawn again, a short sample fails (`SampleShort`, counts only), and
    // PDOK refusing a draw (403, 429) ends it at once, never drawn around.
    const sampled = yield* LiveSample.randomAddresses(area, samples)
    const tallyOf = (retried: ReadonlyArray<CoreTesting.Retried<Outcome>>, judged: typeof sampled): Tally => {
      const outcomes = CoreTesting.outcomesOf(retried)
      return {
        asked: samples,
        tried: outcomes.length,
        withSuffix: Arr.filter(judged, (x) => x.hasSuffix).length,
        nextYear: count(outcomes, "nextYear"),
        thisYearOnly: count(outcomes, "thisYearOnly"),
        stoppedTypes: CoreTesting.countStopped(stopped),
        noSchedule: count(outcomes, "noSchedule"),
        elsewhere: count(outcomes, "elsewhere"),
        missedPlain: count(outcomes, "missedPlain"),
        missedSuffix: count(outcomes, "missedSuffix"),
        notListedPlain: count(outcomes, "notListedPlain"),
        notListedSuffix: count(outcomes, "notListedSuffix"),
        // Homes shown Afvalhulp's other page in place of their calendar, and that page's shapes (never its text).
        noCalendar: Arr.filter(outcomes, (o) => o.startsWith("noCalendar:")).length,
        noCalendarPages: Arr.map(Arr.filter(outcomes, (o) => o.startsWith("noCalendar:")), (o) => o.slice("noCalendar:".length)),
        plainTried: Arr.filter(judged, (x) => !x.hasSuffix).length,
        failed: Arr.filter(outcomes, (o) => o.startsWith("failed:")),
        flaky: CoreTesting.flakyOf(retried),
        unknownTypes: Arr.dedupe(seen),
        unmatchedNames: Arr.dedupe(unmatched),
        sameDaysAsPublished: Arr.filter(fidelity, (f) => f === "same").length,
        differentDays: Arr.filter(fidelity, (f) => f !== "same"),
        // Days in the file past its last full year, not compared; and days Kliko shows there (must be 0).
        fileDaysAhead: Arr.reduce(ahead, 0, (a, b) => a + b),
        shownAhead: Arr.reduce(extraAhead, 0, (a, b) => a + b)
      }
    }
    // One at a time: the site sees about one request a second.
    return yield* LiveSample.judgeEach(
      sampled,
      (s) => CoreTesting.retryFailedOnce(classify(entry, s, seen, fidelity, unmatched, ahead, extraAhead, stopped, api)),
      tallyOf,
      progress
    )
  })

/** One sample's counts (`sample`): counts, lists of tags and page shapes, counts by type; never an address. */
interface Tally {
  readonly asked: number
  readonly tried: number
  readonly withSuffix: number
  readonly nextYear: number
  readonly thisYearOnly: number
  readonly stoppedTypes: Readonly<Record<string, number>>
  readonly noSchedule: number
  readonly elsewhere: number
  readonly missedPlain: number
  readonly missedSuffix: number
  readonly notListedPlain: number
  readonly notListedSuffix: number
  readonly noCalendar: number
  readonly noCalendarPages: ReadonlyArray<string>
  readonly plainTried: number
  readonly failed: ReadonlyArray<string>
  readonly flaky: ReadonlyArray<string>
  readonly unknownTypes: ReadonlyArray<string>
  readonly unmatchedNames: ReadonlyArray<string>
  readonly sameDaysAsPublished: number
  readonly differentDays: ReadonlyArray<string>
  readonly fileDaysAhead: number
  readonly shownAhead: number
}

/** `KLIKO_LIVE_SAMPLES` addresses per area (6 nightly, 30 or more to admit): read here too, for the tests' timeouts. */
const SAMPLES = Number(process.env["KLIKO_LIVE_SAMPLES"] ?? "4")

/** Every rule but the allowance, which `allowanceVerdict` judges: these fail at once, on the first sample and on a recheck. */
const strict = (tally: Tally, units: boolean) => {
  if (!units) assert.isFalse(outage(tally), "Afvalhulp refuses at most half of the sampled plain addresses (more is an outage)")
  assert.deepStrictEqual(tally.failed, [], "no lookup failed")
  assert.deepStrictEqual(tally.differentDays, [], "Kliko shows exactly the days, under the names, of Afvalhulp's calendar file")
  assert.strictEqual(tally.shownAhead, 0, "Kliko shows no day past the last year published to December")
  assert.strictEqual(tally.elsewhere, 0, "no address resolves at another collector")
  if (!units) assert.isAbove(tally.nextYear, 0, "random addresses here resolve with next year's pickups")
  assert.strictEqual(tally.thisYearOnly, 0, "no address has pickups this year but none next year")
  assert.deepStrictEqual(Arr.difference(tally.unknownTypes, KNOWN_UNMAPPED), [], "every product Afvalhulp lists is mapped or known")
}

/**
 * Samples an area, reports and judges it. The owner's decision (16 December 2026): at most 1 in
 * 30 sampled homes may be shown Afvalhulp's other page in place of their calendar (`allowance.ts`);
 * a nightly sample that breaks it is rechecked at 30 fresh homes and judged on those alone. The
 * recheck draws from the whole municipality: the allowance is Terneuzen's, and few units have a
 * calendar (8 of 31 in runs 1 to 4), so 90 units could not yield 30 homes to judge.
 */
const proven = (entry: Registry.Entry, code: string, area: LiveSample.Area, line: Record<string, unknown>, units: boolean) =>
  Effect.gen(function*() {
    const samples = yield* LiveSample.samplesWanted
    // Cut off, it writes the homes judged so far, marked incomplete, and fails (`LiveSample.firstSample`).
    const tally = yield* LiveSample.firstSample(
      samples,
      Limits.firstLimit(samples),
      (progress: (sofar: Tally) => void) => sample(entry, area, samples, progress),
      (stopped) => LiveSample.report({ ...line, ...stopped })
    )
    LiveSample.report({ ...line, ...tally })
    strict(tally, units)
    const first = allowanceVerdict(tally, samples, "first")
    if (first !== "recheck") return assert.strictEqual(first, "pass", LiveSample.verdictMessage(first))
    const recheck = yield* LiveSample.recheckSample((n) => sample(entry, { code }, n)).pipe(Effect.timeout(Limits.RECHECK_LIMIT))
    LiveSample.report({ ...line, recheck: true, ...recheck })
    strict(recheck, false)
    const verdict = allowanceVerdict(recheck, LiveSample.RECHECK_DRAWS, "recheck")
    assert.strictEqual(verdict, "pass", LiveSample.verdictMessage(verdict))
  })

const served = Arr.flatMap(Registry.entries, (entry) => Arr.map(entry.served, (municipality) => ({ entry, municipality })))

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: every served municipality", () => {
  it.live.each(served)("Afvalhulp: $municipality.name", ({ entry, municipality }) =>
    proven(entry, municipality.code, { code: municipality.code }, { entry: entry.id, code: municipality.code }, false).pipe(
      Effect.provide(stackFor(entry))
    ), Limits.testTimeout(SAMPLES))
})

/**
 * Units only: Afvalhulp's address list is not the national one, so a unit can
 * be unknown to it while its bare number is listed. Such a unit is "not listed"
 * (counted as `notListedSuffix`), never the bare number's days; every unit it does
 * find must show exactly its own calendar file's days.
 */
describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: units with a letter or addition", () => {
  it.live.each(served)("Afvalhulp: $municipality.name, units", ({ entry, municipality }) =>
    proven(
      entry,
      municipality.code,
      { code: municipality.code, filter: "(huisletter:* OR huisnummertoevoeging:*)" },
      { entry: entry.id, stratum: "units", code: municipality.code },
      true
    ).pipe(Effect.provide(stackFor(entry))), Limits.testTimeout(SAMPLES))
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: Afvalhulp's own answers", () => {
  const collector = Effect.map(Effect.service(MijnAfvalhulp), (api) => toCollector(Registry.entries[0], api))

  it.live("a postcode Afvalhulp does not serve is not found", () =>
    Effect.gen(function*() {
      // 0000ZZ cannot exist: Dutch postcodes start at 1000.
      const query = yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" }))
      const api = yield* MijnAfvalhulp
      assert.strictEqual((yield* Effect.flip(api.findAddresses(query)))._tag, "PostcodeNotServed")
      assert.strictEqual((yield* Effect.flip((yield* collector).findAddresses(query)))._tag, "AddressNotFound")
    }).pipe(Effect.provide(sdk)), 60_000)

  it.live("a unit that does not exist is not found, never the bare number or not listed", () =>
    Effect.gen(function*() {
      const sampled = yield* LiveSample.someAddress({ code: "0715" }) // Terneuzen
      // No real address has the addition ZZ9: Afvalhulp must not answer for it.
      const query = yield* Effect.orDie(
        Address.toQuery({ postCode: sampled.input.postCode, houseNumber: sampled.input.houseNumber, addition: "ZZ9" })
      )
      const outcome = yield* (yield* collector).findAddresses(query).pipe(
        Effect.map(() => "found"),
        Effect.catch((e) => Effect.succeed(e._tag))
      )
      assert.strictEqual(outcome, "AddressNotFound")
    }).pipe(Effect.provide(Layer.merge(sdk, http))), 60_000)
})
