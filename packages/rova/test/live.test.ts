/**
 * Contract test against the real API: the proof behind the registry, the
 * canary for upstream drift, and the reminder for municipalities moving to
 * ROVA. Skipped unless `KLIKO_LIVE=1`.
 *
 * For every served municipality it picks random addresses from PDOK at run
 * time and asks the full stack (PDOK locator, the ROVA collector) about them.
 * Addresses are never written down or logged: only counts are, and ROVA's own
 * names for streams no rule covers.
 *
 * A municipality ROVA takes over on a known date (`Registry.starts`) is
 * sampled like any other, its days compared from the first day on. From the
 * day after that day its line reports "switched" and does not fail: the entry
 * stays, so days before the switch remain gaps, never "no pickups".
 *
 * An upcoming municipality (`Registry.upcoming`) is skipped until its date.
 * From then on it is sampled at ROVA and the test fails with "due", counts
 * attached, until it is verified and moved to `served`. One without ROVA's
 * number (Arnhem) fails with "due" as soon as ROVA lists it, so it can be
 * proven and given a `starts` entry before its date.
 *
 *   KLIKO_LIVE=1 bun run test
 *   KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=8 bun run test           # more addresses per municipality
 *   KLIKO_LIVE=1 KLIKO_LIVE_REPORT=/tmp/rova.jsonl ...        # counts per municipality, one JSON line each
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Calendar, CollectorUnavailable, PickupType, PlainDate, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import { Pdok } from "@kliko/pdok"
import { LiveOutcome, LiveSample, PublicationWatch } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Schema from "effect/Schema"
import { Registry, Rova, RovaConfig, toCollector } from "../src/index.ts"
import * as GripDiagnostic from "./gripDiagnostic.ts"
import * as Limits from "./liveLimits.ts"
import * as Reminders from "./reminders.ts"
import * as Withdrawn from "./withdrawn.ts"
import { WITHDRAWN } from "./withdrawn.ts"
import { GripLocation } from "../src/schemas/Wire.ts"

const http = FetchHttpClient.layer
const sdk = Rova.layer.pipe(Layer.provide(http))

/** The full stack over one registry: PDOK routes, ROVA answers. */
const stackFor = (registry: Registry.Registry) =>
  Calendar.layer(Effect.map(Effect.service(Rova), (api) => Arr.of(toCollector(registry, api)))).pipe(
    Layer.provide(ResponseCache.layerNone),
    Layer.provide(Pdok.layer().pipe(Layer.provide(http))),
    Layer.provideMerge(sdk),
    Layer.provideMerge(http)
  )
const stack = stackFor(Registry.registry)

/** What happened to one address, as a tag: errors are reduced to their tag, so a failure never prints the address. */
type Outcome =
  | "nextYear" // resolved at ROVA; regular pickups after January next year
  | "thisYearOnly" // resolved at ROVA; pickups, but none next calendar year
  | "noSchedule" // resolved at ROVA; ROVA lists no day at all (shared containers)
  | "dropOffOnly" // resolved at ROVA; days, but none for a regular bin (a drop-off truck, an unmapped stream)
  | "elsewhere" // resolved at another collector
  | "missedPlain" // not found, no letter or addition
  | "missedSuffix" // not found or ambiguous, with a letter or addition
  | `failed:${string}` // anything else, by error tag, twice in a row

const NOT_REGULAR: ReadonlyArray<string> = ["TREE", "BRANCHES", "TEXTILE", "MOBILE_DROP_OFF"]

/** Streams no rule maps, seen and accepted as shown under ROVA's own name (see VERIFICATION.md). */
const KNOWN_UNMAPPED: ReadonlyArray<string> = ["Medisch afval"]

const RawDay = Schema.Struct({ date: Schema.String })
const RawGrip = Schema.Struct({
  nextDate: Schema.NullOr(Schema.Struct({ date: Schema.String })),
  fullSchedule: Schema.Array(Schema.String)
})

/**
 * The oracle: every day ROVA publishes for an address between two dates, calendar and GRIP-wagen,
 * read straight from its API with nothing of the SDK's. Kliko must show exactly these days.
 */
const publishedDays = (at: Calendar.Located, from: string, to: string) =>
  Effect.gen(function*() {
    const [postalCode = "", houseNumber = "", addition = ""] = at.address.id.split(":")
    const client = (yield* HttpClient.HttpClient).pipe(
      HttpClient.mapRequest(HttpClientRequest.setHeader("Accept", "application/json"))
    )
    const json = <S extends Schema.Top>(path: string, params: Record<string, string>, schema: S) =>
      client.get(`https://www.rova.nl${path}`, { urlParams: params }).pipe(
        Effect.flatMap((response) => response.status === 204 ? Effect.succeed(Option.none()) : Effect.map(HttpClientResponse.schemaBodyJson(schema)(response), Option.some))
      )
    const years = Arr.range(Number(from.slice(0, 4)), Number(to.slice(0, 4)))
    const calendarDays = yield* Effect.forEach(years, (year) =>
      json("/api/waste-calendar/year", { postalcode: postalCode, houseNumber, addition, year: String(year) }, Schema.Array(RawDay)))
    const grip = yield* json("/api/my-rova/grip/location", { postalCode, housenumber: houseNumber, addition, token: "" }, RawGrip)
    const gripDays = Option.match(grip, {
      onNone: () => [],
      onSome: (g) => [...g.fullSchedule, ...(g.nextDate === null ? [] : [g.nextDate.date])]
    })
    const days = [...Arr.flatMap(Arr.getSomes(calendarDays), Arr.map((d) => d.date)), ...gripDays]
    return Arr.dedupe(Arr.sort(Arr.filter(Arr.map(days, (d) => d.slice(0, 10)), (d) => d >= from && d <= to), Order.String))
  })

/**
 * What the GRIP endpoint answers, in fixed words only: never a value from the body, and no digits
 * (the nightly summary turns every digit into `#`). The SDK reports every GRIP answer it cannot read
 * as "unreadable response"; this tells the nightly log which answer it was.
 */
const gripShape = (status: number, contentType: string, body: Option.Option<unknown>, addressStatus: number): string => {
  const json = contentType.startsWith("application/json")
  const kind = status >= 500 ? "a server error" : status >= 400 ? "a client error" : status >= 300 ? "a redirect" : "another success"
  if (status === 204) return "no content"
  const parsed = Option.getOrUndefined(body)
  if (status === 500 && json && Schema.is(Schema.Struct({ code: Schema.Literal("ADDRESS_INVALID") }))(parsed)) {
    return `address invalid, ${addressStatus === 200 ? "yet the address endpoint knows it" : "nor does the address endpoint know it"}`
  }
  if (status !== 200) return `${kind}${json ? " with JSON" : ""}`
  if (!json) return "not JSON"
  if (Option.isNone(body)) return "JSON that does not parse"
  // Judged by the SDK's own schema: a shape only the loose oracle reads (a new date form) is not "readable now".
  if (Option.isSome(Schema.decodeUnknownOption(GripLocation)(parsed))) return "readable now"
  return Schema.is(RawGrip)(parsed) ? "readable raw, not by the SDK" : "another shape"
}

/** Asks the GRIP and address endpoints again, raw, and names the GRIP answer with {@link gripShape}. */
const gripAnswer = (at: Calendar.Located) =>
  Effect.gen(function*() {
    const [postalCode = "", houseNumber = "", addition = ""] = at.address.id.split(":")
    const client = yield* HttpClient.HttpClient
    const get = (path: string, params: Record<string, string>) =>
      client.get(`https://www.rova.nl${path}`, { urlParams: params, headers: { Accept: "application/json" } })
    const grip = yield* get("/api/my-rova/grip/location", { postalCode, housenumber: houseNumber, addition, token: "" })
    const body = yield* grip.json.pipe(Effect.map(Option.some), Effect.orElseSucceed(() => Option.none()))
    const address = yield* get("/api/address", { postalCode, housenumber: houseNumber, addition })
    return gripShape(grip.status, grip.headers["content-type"] ?? "", body, address.status)
  }).pipe(Effect.orElseSucceed(() => "no answer"))

/**
 * The diagnostic's one request for a home GRIP refused: its calendar for the year the next-year rule judges, counted
 * by {@link GripDiagnostic.calendarSeen}. The answer is never kept or logged.
 */
const refusedCalendar = (at: Calendar.Located, today: PlainDate.PlainDate) =>
  Effect.gen(function*() {
    const [postalCode = "", houseNumber = "", addition = ""] = at.address.id.split(":")
    const client = yield* HttpClient.HttpClient
    const response = yield* client.get("https://www.rova.nl/api/waste-calendar/year", {
      urlParams: { postalcode: postalCode, houseNumber, addition, year: String(GripDiagnostic.diagnosticYear(today)) },
      headers: { Accept: "application/json" }
    })
    const body = yield* response.json.pipe(Effect.orElseSucceed(() => undefined))
    return GripDiagnostic.calendarSeen(response.status, body)
  }).pipe(Effect.timeout("10 seconds"))

const RawMunicipality = Schema.Struct({ id: Schema.Int, name: Schema.String })

/** Letters only, lower case: ROVA writes "Oost-Gelre" where the CBS writes "Oost Gelre". */
const nameKey = (name: string) => name.toLowerCase().replace(/[^a-z]/g, "")

/** The municipalities ROVA's own API lists (`/api/municipalities`), as name keys, within 30 seconds. */
const listedAtRova = Effect.gen(function*() {
  const client = (yield* HttpClient.HttpClient).pipe(
    HttpClient.mapRequest(HttpClientRequest.setHeader("Accept", "application/json"))
  )
  const response = yield* client.get("https://www.rova.nl/api/municipalities")
  const listed = yield* HttpClientResponse.schemaBodyJson(Schema.Array(RawMunicipality))(response)
  return Arr.map(listed, (m) => nameKey(m.name))
}).pipe(Effect.timeout("30 seconds"))

const classify = (sampled: LiveSample.Sampled, seen: Array<string>, fidelity: Array<string>, early: Array<number>, stopped: Array<ReadonlyArray<string>>, home: GripDiagnostic.Slot) =>
  Effect.gen(function*() {
    const calendar = yield* Calendar.Calendar
    const today = yield* PlainDate.today()
    const at = yield* calendar.resolve(sampled.input)
    if (at.collector.id !== "rova") return "elsewhere" satisfies Outcome
    const to = PlainDate.addDays(today, 400)
    // ROVA's window here: from its first day when it takes the municipality over later.
    const window = CoreTesting.windowAt(calendar.collectors, at)
    const from = CoreTesting.firstAsked(window, today)
    // A GRIP answer the SDK could not read is asked again raw, so the log says which answer it was.
    const all = yield* calendar.pickups(at, { from: CoreTesting.lookBack(today), to }).pipe(
      Effect.catchTag("CollectorUnavailable", (error) =>
        error.detail.startsWith("grip:")
          ? Effect.flatMap(gripAnswer(at), (shape) => {
            const named = new CollectorUnavailable({ ...error, detail: `${error.detail} (${shape})` })
            // A refused home: count whether ROVA published its calendar, then fail exactly as before (a diagnostic, never a verdict).
            return GripDiagnostic.isGripRefusal(error)
              ? GripDiagnostic.recordThenFail(named, home, refusedCalendar(at, today))
              : Effect.fail(named)
          })
          : Effect.fail(error))
    )
    const pickups = Arr.filter(all, (p) => p.date >= from)
    const published = yield* publishedDays(at, today, to)
    // Days ROVA lists before its first day: never shown, only counted.
    if (Arr.some(published, (d) => d < from)) early.push(1)
    // Every day ROVA publishes from its first day, and no other: compared with its raw API.
    const shown = Arr.dedupe(Arr.sort(Arr.map(pickups, (p) => p.date), Order.String))
    fidelity.push(CoreTesting.compareDays(Arr.filter(published, (d) => d >= from), shown))
    seen.push(...Arr.map(Arr.filter(pickups, (p) => PickupType.PickupType.guards.Unknown(p.type)), (p) => PickupType.key(p.type)))
    // Only mapped bins count: a drop-off truck or an unknown stream is never proof of a collection.
    // The days just past count too: a home whose bins stopped then is "this year only", not a home without bins.
    const regular = Arr.filter(all, (p) =>
      !Arr.contains(NOT_REGULAR, PickupType.key(p.type)) && !PickupType.PickupType.guards.Unknown(p.type))
    // Next year counts as published only with a pickup after January.
    // In December, next year must be published: a pickup after January. The rest of the year the
    // calendar must still run ahead (a pickup more than two weeks out), so January isn't "this year only".
    // A dated switch moves the bar to this collector's own window in the municipality (see `reach`).
    const outcome = CoreTesting.calendarOf(regular, today, CoreTesting.windowAt(calendar.collectors, at))
    stopped.push(CoreTesting.stoppedTypes(regular, today, CoreTesting.windowAt(calendar.collectors, at)))
    return (outcome === "noSchedule" && published.length > 0 ? "dropOffOnly" : outcome) satisfies Outcome
  }).pipe(
    Effect.catch((error): Effect.Effect<Outcome> => {
      // Our own fixed wording, never response content: safe to count.
      if (error._tag === "CollectorUnavailable") return Effect.succeed(LiveOutcome.failed(error) satisfies Outcome)
      const missed: Outcome = sampled.hasSuffix || error._tag === "AmbiguousAddress" ? "missedSuffix" : "missedPlain"
      const failed: Outcome = `failed:${error._tag}`
      return Effect.succeed(error._tag === "AddressNotFound" || error._tag === "AmbiguousAddress" ? missed : failed)
    })
  )

const count = (outcomes: ReadonlyArray<Outcome>, outcome: Outcome) => Arr.filter(outcomes, (o) => o === outcome).length

/**
 * Asks about `samples` random addresses in a municipality; returns counts only. `progress` gets the counts of the
 * homes judged so far after each one (`LiveSample.judgeEach`), so a first sample cut off still says how far it got.
 */
const sample = (code: string, samples: number, progress: (sofar: Tally) => void = () => {}) =>
  Effect.gen(function*() {
    const seen: Array<string> = []
    const fidelity: Array<string> = []
    const early: Array<number> = []
    const stopped: Array<ReadonlyArray<string>> = []
    const sampled = yield* LiveSample.randomAddresses({ code }, samples)
    const homes = Arr.map(sampled, () => GripDiagnostic.slot())
    const tallyOf = (retried: ReadonlyArray<CoreTesting.Retried<Outcome>>, judged: typeof sampled): Tally => {
      const outcomes = CoreTesting.outcomesOf(retried)
      return {
        tried: outcomes.length,
        withSuffix: Arr.filter(judged, (x) => x.hasSuffix).length,
        nextYear: count(outcomes, "nextYear"),
        thisYearOnly: count(outcomes, "thisYearOnly"),
        stoppedTypes: CoreTesting.countStopped(stopped),
        noSchedule: count(outcomes, "noSchedule"),
        dropOffOnly: count(outcomes, "dropOffOnly"),
        elsewhere: count(outcomes, "elsewhere"),
        missedPlain: count(outcomes, "missedPlain"),
        missedSuffix: count(outcomes, "missedSuffix"),
        failed: Arr.filter(outcomes, (o) => o.startsWith("failed:")),
        flaky: CoreTesting.flakyOf(retried),
        unknownPairs: Arr.dedupe(seen),
        sameDaysAsPublished: Arr.filter(fidelity, (f) => f === "same").length,
        // Homes with days ROVA lists before its first day here: hidden, counted to show the window does its work.
        daysBeforeStart: early.length,
        differentDays: Arr.filter(fidelity, (f) => f !== "same"),
        // Homes GRIP refused at least once, by whether ROVA published their calendar (a diagnostic: their outcomes are unchanged).
        gripRefused: GripDiagnostic.tally(homes)
      }
    }
    return yield* LiveSample.judgeEach(sampled, (s, i) =>
      CoreTesting.retryFailedOnce(classify(s, seen, fidelity, early, stopped, homes[i] ?? GripDiagnostic.slot())), tallyOf, progress, 2)
  })

/** One sample's counts (`sample`): counts, lists of tags, counts by type; never an address. */
interface Tally {
  readonly tried: number
  readonly withSuffix: number
  readonly nextYear: number
  readonly thisYearOnly: number
  readonly stoppedTypes: Readonly<Record<string, number>>
  readonly noSchedule: number
  readonly dropOffOnly: number
  readonly elsewhere: number
  readonly missedPlain: number
  readonly missedSuffix: number
  readonly failed: ReadonlyArray<string>
  readonly flaky: ReadonlyArray<string>
  readonly unknownPairs: ReadonlyArray<string>
  readonly sameDaysAsPublished: number
  readonly daysBeforeStart: number
  readonly differentDays: ReadonlyArray<string>
  readonly gripRefused: ReturnType<typeof GripDiagnostic.tally>
}

/** `KLIKO_LIVE_SAMPLES` addresses per municipality (6 nightly, 30 or more to admit): read here too, for the tests' timeouts. */
const SAMPLES = Number(process.env["KLIKO_LIVE_SAMPLES"] ?? "4")

/** A first sample under its own limit, growing with the sample; cut off, it writes the homes judged so far, marked incomplete, and fails. */
const firstSample = (code: string, line: Record<string, unknown>) =>
  Effect.gen(function*() {
    const samples = yield* LiveSample.samplesWanted
    return yield* LiveSample.firstSample(
      samples,
      Limits.firstLimit(samples),
      (progress: (sofar: Tally) => void) => sample(code, samples, progress),
      (stopped) => report({ ...line, ...stopped })
    )
  })

/** Counts only: one JSON line per municipality, for VERIFICATION.md and the nightly summary. */
const report = (line: Record<string, unknown>) =>
  LiveSample.report({ entry: "rova", ...line })

describe("gripShape", () => {
  it("names each GRIP answer in fixed words, without digits", () => {
    const json = "application/json"
    const some = Option.some
    const none = Option.none()
    const cases = [
      gripShape(204, "", none, 200),
      gripShape(500, json, some({ code: "ADDRESS_INVALID" }), 200),
      gripShape(500, json, some({ code: "ADDRESS_INVALID" }), 404),
      gripShape(500, json, some({ code: "OTHER" }), 200),
      gripShape(502, "text/html", none, 200),
      gripShape(403, "text/html", none, 200),
      gripShape(301, "text/html", none, 200),
      gripShape(202, json, some({}), 200),
      gripShape(200, "text/html", none, 200),
      gripShape(200, json, none, 200),
      gripShape(200, json, some({ nextDate: { date: "2027-01-09" }, fullSchedule: ["2027-01-09"] }), 200),
      gripShape(200, json, some({ nextDate: null, fullSchedule: ["09-01-2027"] }), 200),
      gripShape(200, json, some({ nextDate: "soon" }), 200)
    ]
    assert.deepStrictEqual(cases, [
      "no content",
      "address invalid, yet the address endpoint knows it",
      "address invalid, nor does the address endpoint know it",
      "a server error with JSON",
      "a server error",
      "a client error",
      "a redirect",
      "another success with JSON",
      "not JSON",
      "JSON that does not parse",
      "readable now",
      "readable raw, not by the SDK",
      "another shape"
    ])
    assert.isFalse(cases.some((c) => /\d/.test(c)))
  })
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: every served municipality", () => {
  it.live.each(Registry.registry.served)("ROVA: $municipality.name", ({ municipality }) =>
    Effect.gen(function*() {
      const tally = yield* firstSample(municipality.code, { code: municipality.code })
      report({ code: municipality.code, ...tally })
      assert.deepStrictEqual(tally.failed, [], "no lookup failed")
      assert.deepStrictEqual(tally.differentDays, [], "Kliko shows exactly the days ROVA publishes")
      assert.strictEqual(tally.elsewhere, 0, "no address resolves at another collector")
      assert.isAbove(tally.nextYear, 0, "random addresses here resolve with next year's pickups")
      assert.strictEqual(tally.thisYearOnly, 0, "no address has pickups this year but none next year")
      // An unmapped stream counts as a bin to put out: a new one (say, the GRIP-wagen under a new
      // name) must be looked at, not passed quietly. ROVA's names only; never an address.
      assert.deepStrictEqual(Arr.difference(tally.unknownPairs, KNOWN_UNMAPPED), [], "every stream ROVA lists is mapped or known")
    }).pipe(Effect.provide(stack)), Limits.testTimeout(SAMPLES))
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: dated starts", () => {
  it.live("dated starts: listed, and kept once the first day has passed", () =>
    Effect.gen(function*() {
      const today = yield* PlainDate.today()
      // One line per start: "not yet" until its first day, then "switched", never due. The entry stays, so a past
      // day before it stays a gap (`Testing.startsPassed`).
      for (const start of Registry.registry.starts) {
        const line = { watch: `ROVA starts in ${start.municipality.name} on ${start.firstDay}`, code: start.municipality.code }
        if (Reminders.startPassed(start.firstDay, today)) PublicationWatch.switched(line)
        else PublicationWatch.remind({ ...line, due: false })
      }
    }).pipe(Effect.provide(stack)), 30_000)
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: municipalities moving to ROVA, due once their date passes", () => {
  it.live.each(Registry.registry.upcoming)("$municipality.name, from $from", (upcoming) =>
    Effect.gen(function*() {
      const today = yield* PlainDate.today()
      // A reminder in the summary: due once its date has passed, or (without ROVA's number yet) once ROVA lists it.
      const remind = (listedNow: boolean) =>
        PublicationWatch.remind({
          watch: `${upcoming.municipality.name} moves to ROVA on ${upcoming.from}`,
          code: upcoming.municipality.code,
          due: Reminders.moveDue(upcoming.from, today, listedNow)
        })
      if (upcoming.rovaId !== undefined) remind(false)
      if (upcoming.rovaId === undefined) {
        const listed = yield* listedAtRova
        // The list must be ROVA's own: every municipality it serves is on it, so an absence means something.
        const missing = Arr.filter(Registry.registry.served, (s) => !Arr.contains(listed, nameKey(s.municipality.name)))
        assert.deepStrictEqual(Arr.map(missing, (s) => s.municipality.name), [], "ROVA lists every municipality it serves")
        remind(Arr.contains(listed, nameKey(upcoming.municipality.name)))
        // ROVA lists a municipality once it has its addresses: from then it can be proven before its date.
        assert.notInclude(
          listed,
          nameKey(upcoming.municipality.name),
          `due: ROVA now lists ${upcoming.municipality.name}. Add its number (rovaId), sample it at 30, and once proven ` +
            `serve it with a starts entry from ${upcoming.from} (no previous when a collector in Kliko hands it over)`
        )
      }
      if (today < upcoming.from) return // not due yet: nothing to do
      assert.isDefined(upcoming.rovaId, `due since ${upcoming.from}: look up ROVA's number for it in /api/municipalities`)
      const candidate: Registry.Registry = {
        ...Registry.registry,
        served: [{ rovaId: upcoming.rovaId ?? 0, municipality: upcoming.municipality }],
        starts: [{ municipality: upcoming.municipality, firstDay: upcoming.from }]
      }
      const line = { code: upcoming.municipality.code, due: upcoming.from }
      const tally = yield* firstSample(upcoming.municipality.code, line).pipe(Effect.provide(stackFor(candidate)))
      report({ ...line, ...tally })
      // Always fails once due: the reminder to verify it and move it to `served`
      // (see .github/live-check.md), taking it off its old collector in the same change.
      assert.fail(
        `due since ${upcoming.from}: ${tally.nextYear} of ${tally.tried} sampled homes have ROVA pickups next year. ` +
          "Verify with more samples, then move it to served."
      )
    }).pipe(Effect.provide(http)), Limits.testTimeout(SAMPLES))
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: excluded municipalities", () => {
  it.live.each(Registry.registry.excluded)("$municipality.name never reaches ROVA", ({ municipality }) =>
    Effect.gen(function*() {
      const collector = toCollector(Registry.registry, yield* Rova)
      const outcomes = yield* Effect.forEach(Arr.makeBy(4, () => municipality.code), (code) =>
        LiveSample.someAddress({ code }).pipe(
          Effect.flatMap((s) => Effect.orDie(Address.toQuery(s.input))),
          Effect.flatMap(collector.findAddresses),
          // Reduced to a tag first: a surprise success would otherwise print the address.
          Effect.map(() => "found"),
          // PDOK refusing a draw (403, 429) fails the test: never counted as a neighbour's answer.
          Effect.catchIf((error) => !LiveSample.isRefused(error), (error) =>
            Effect.succeed(typeof error === "object" && error !== null && "_tag" in error ? String(error._tag) : "error"))
        ))
      assert.notInclude(outcomes, "found")
    }).pipe(Effect.provide(Layer.merge(sdk, http))), 60_000)
})

/**
 * The withdrawn watch's plan, also its test's time limit (`PublicationWatch.testTimeout`). Its probe asks the SDK
 * (one `Upstream.send` at ROVA's request timeout, retries included) and, on ROVA's 500, asks again raw, one
 * attempt at the same timeout.
 */
const WITHDRAWN_WATCH: PublicationWatch.Plan = {
  homes: 4,
  probeTimeout: Duration.sum(PublicationWatch.sendBound(RovaConfig.DEFAULT_REQUEST_TIMEOUT), RovaConfig.DEFAULT_REQUEST_TIMEOUT)
}

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: left out until ROVA answers again", () => {
  it.live.each(WITHDRAWN)("$municipality.name: due once ROVA answers its addresses again", (withdrawn) =>
    Effect.gen(function*() {
      const candidate: Registry.Registry = {
        ...Registry.registry,
        served: [withdrawn],
        excluded: Arr.filter(Registry.registry.excluded, (x) => x.municipality.code !== withdrawn.municipality.code),
        starts: [],
        upcoming: []
      }
      const collector = toCollector(candidate, yield* Rova)
      const client = (yield* HttpClient.HttpClient).pipe(HttpClient.followRedirects(0))
      // ROVA's refusal and an outage's 500 share the SDK's tag: ask again, raw, and judge the body (never logged).
      const refusedRaw = (input: LiveSample.Sampled["input"]) =>
        client.get("https://www.rova.nl/api/address", {
          urlParams: { postalCode: input.postCode, housenumber: String(input.houseNumber), addition: `${input.houseLetter}${input.addition}`.toUpperCase() },
          headers: { Accept: "application/json" }
        }).pipe(
          Effect.flatMap((response) =>
            response.json.pipe(Effect.map((body) => Withdrawn.isRefusal(response.status, body)), Effect.orElseSucceed(() => false))),
          Effect.timeout(RovaConfig.DEFAULT_REQUEST_TIMEOUT)
        )
      const counts = yield* PublicationWatch.probe({
        ...WITHDRAWN_WATCH,
        area: { code: withdrawn.municipality.code },
        probe: (home) =>
          Effect.orDie(Address.toQuery(home.input)).pipe(
            Effect.flatMap(collector.findAddresses),
            // Reduced to a word first: a success would otherwise print the address.
            Effect.map((): Withdrawn.Seen => "found"),
            Effect.catchTags({
              AddressNotFound: () => Effect.succeed<Withdrawn.Seen>("notFound"),
              CollectorUnavailable: (e) =>
                e.detail === Withdrawn.REFUSAL_DETAIL
                  ? Effect.flatMap(refusedRaw(home.input), (refused) =>
                    refused ? Effect.succeed<Withdrawn.Seen>("refused") : Effect.fail(new Withdrawn.NotRovaRefusal()))
                  : Effect.fail(e)
            }),
            Effect.map(Withdrawn.judge)
          )
      })
      const verdict = PublicationWatch.verdict(counts)
      PublicationWatch.report({ watch: `${withdrawn.municipality.name} refused by ROVA`, code: withdrawn.municipality.code, counts, verdict })
      report({ code: withdrawn.municipality.code, watch: "withdrawn", tried: counts.asked, byTag: Withdrawn.byTag(counts) })
      assert.strictEqual(
        verdict,
        "notYet",
        PublicationWatch.message(
          verdict,
          counts,
          `ROVA answers ${counts.published} of ${counts.asked} sampled ${withdrawn.municipality.name} homes again. ` +
            "Verify at 30 samples, then move it back to served (see .github/live-check.md)"
        )
      )
    }).pipe(Effect.provide(Layer.merge(sdk, http))), PublicationWatch.testTimeout(WITHDRAWN_WATCH))
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: ROVA's own answers", () => {
  const collector = Effect.map(Effect.service(Rova), (api) => toCollector(Registry.registry, api))

  it.live("an unknown address is AddressNotFound", () =>
    Effect.gen(function*() {
      // 0000ZZ cannot exist: Dutch postcodes start at 1000.
      const query = yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" }))
      const error = yield* Effect.flip((yield* collector).findAddresses(query))
      assert.strictEqual(error._tag, "AddressNotFound")
    }).pipe(Effect.provide(sdk)), 30_000)

  it.live("a unit that does not exist is not confirmed", () =>
    Effect.gen(function*() {
      const sampled = yield* LiveSample.someAddress({ code: "0193" }) // Zwolle
      // No real address has the addition ZZ9: ROVA must not answer for it.
      const query = yield* Effect.orDie(
        Address.toQuery({ postCode: sampled.input.postCode, houseNumber: sampled.input.houseNumber, addition: "ZZ9" })
      )
      const outcome = yield* (yield* collector).findAddresses(query).pipe(
        Effect.map(() => "found"),
        Effect.catch((e) => Effect.succeed(e._tag))
      )
      assert.strictEqual(outcome, "AddressNotFound")
    }).pipe(Effect.provide(Layer.merge(sdk, http))), 30_000)
})
