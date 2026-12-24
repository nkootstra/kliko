/**
 * Contract test against the real APIs: the proof behind the registry, and the
 * canary for upstream drift. Skipped unless `KLIKO_LIVE=1`.
 *
 * For every served municipality it picks random addresses from PDOK at run
 * time and asks the full stack (PDOK locator, every Ximmio collector) about
 * them. Addresses are never written down or logged: only counts are.
 *
 *   KLIKO_LIVE=1 bun run test
 *   KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=8 bun run test     # more addresses per municipality
 *   KLIKO_LIVE=1 KLIKO_LIVE_REPORT=/tmp/live.jsonl ... # counts per municipality, one JSON line each
 *
 * Optionally also checks one address you choose (kept in your environment):
 * `KLIKO_LIVE_POSTCODE`, `KLIKO_LIVE_HOUSE_NUMBER`, `KLIKO_LIVE_HOUSE_LETTER`.
 */
import { assert, describe, it } from "@effect/vitest"
import {
  Address,
  Calendar,
  CollectorUnavailable,
  PickupType,
  PlainDate,
  ResponseCache,
  Testing as CoreTesting
} from "@kliko/core"
import { Pdok } from "@kliko/pdok"
import { LiveOutcome, LiveSample, PublicationWatch } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Config from "effect/Config"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Schema from "effect/Schema"
import { TestClock } from "effect/testing"
import { collectors, Tenant, Testing, Ximmio } from "../src/index.ts"
import { judgeWithRecheck, judgementMessage } from "./judge.ts"
import { pendingRechecks, recheckDue } from "./rechecks.ts"

const http = FetchHttpClient.layer
const sdk = Ximmio.layer.pipe(Layer.provide(Pdok.layerRegister()), Layer.provide(http))
const stack = Calendar.layer(collectors).pipe(
  Layer.provide(ResponseCache.layerNone),
  Layer.provide(Pdok.layer().pipe(Layer.provide(http))),
  Layer.provideMerge(sdk),
  Layer.provideMerge(http)
)

/**
 * What happened to one address, as a tag. Errors are reduced to their tag
 * here, so an assertion failure can never print the address they carry.
 */
type Outcome =
  | "nextYear" // resolved at the tenant; pickups next calendar year
  | "thisYearOnly" // resolved at the tenant; pickups, but none next calendar year
  | "noSchedule" // resolved at the tenant; no pickups at all (no kerbside collection)
  | "elsewhere" // resolved at another collector
  | "missedPlain" // not found, no letter or addition
  | "missedSuffix" // not found or ambiguous, with a letter or addition
  | `failed:${string}` // anything else, twice in a row: a collector's failure by reason and detail, others by error tag
  | `flaky:${string}` // failed once, then answered: reported, not failing

/**
 * Dated types seen live and left unmapped on purpose: Ximmio gives no description to decide from.
 * Avalex's GREENBASKET is probably Delft's small city-centre GFT bin, but that is not proven, so it is
 * shown as "check with your collector". Anything new fails the check until it is mapped or added here.
 */
const KNOWN_UNMAPPED: ReadonlyArray<string> = ["GREENBASKET"]

const RawCalendar = Schema.Struct({
  dataList: Schema.NullOr(Schema.Array(Schema.Struct({ pickupDates: Schema.Array(Schema.String) })))
})

/**
 * The oracle: every day the tenant publishes for an address between two dates, read straight from
 * Ximmio's API with nothing of the SDK's. Kliko must show exactly these days.
 */
const publishedDays = (tenant: Tenant.Tenant, at: Calendar.Located, from: string, to: string) =>
  Effect.gen(function*() {
    const client = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk)
    const request = yield* HttpClientRequest.post(`${tenant.host}/api/GetCalendar`).pipe(
      HttpClientRequest.bodyJson({ companyCode: tenant.companyCode, uniqueAddressID: at.address.id, startDate: from, endDate: to })
    )
    const body = yield* Effect.flatMap(client.execute(request), HttpClientResponse.schemaBodyJson(RawCalendar))
    const days = Arr.flatMap(body.dataList ?? [], (entry) => Arr.map(entry.pickupDates, (d) => d.slice(0, 10)))
    return Arr.dedupe(Arr.sort(Arr.filter(days, (d) => d >= from && d <= to), Order.String))
  })

/** Not a household's own bin: a home with only these has no kerbside collection of its own. */
const NOT_REGULAR: ReadonlyArray<string> = ["TREE", "BRANCHES", "TEXTILE", "MOBILE_DROP_OFF"]

const classify = (
  tenant: Tenant.Tenant,
  sampled: LiveSample.Sampled,
  unknown: Array<string>,
  last: Array<string>,
  fidelity: Array<string>,
  shortTypes: Array<string>,
  stopped: Array<ReadonlyArray<string>>
) =>
  Effect.gen(function*() {
    const calendar = yield* Calendar.Calendar
    const today = yield* PlainDate.today()
    const at = yield* calendar.resolve(sampled.input)
    if (at.collector.id !== tenant.id) return "elsewhere" satisfies Outcome
    const to = PlainDate.addDays(today, 400)
    // A tenant that starts here later is compared from its first day: before it, its days are not shown.
    const first = CoreTesting.windowAt(calendar.collectors, at).firstDay
    const from = Option.getOrElse(Option.filter(first, (d) => d > today), () => today)
    const all = yield* calendar.pickups(at, { from: CoreTesting.lookBack(today), to })
    const pickups = Arr.filter(all, (p) => p.date >= from)
    // Every day the tenant publishes, and no other: compared with its raw API.
    const shown = Arr.dedupe(Arr.sort(Arr.map(pickups, (p) => p.date), Order.String))
    fidelity.push(CoreTesting.compareDays(yield* publishedDays(tenant, at, from, to), shown))
    // Dated types no rule maps: Kliko can't say whether each is a bin to put out, so each must be looked at.
    unknown.push(...Arr.map(Arr.filter(pickups, (p) => PickupType.PickupType.guards.Unknown(p.type)), (p) => PickupType.key(p.type)))
    // Only regular bins count, as in the other platforms' checks: a home whose only entries are a
    // Christmas-tree round, branches, textiles or a drop-off truck has no kerbside collection of its own.
    // The days just past count too: a home whose bins stopped then is "this year only", not a home without bins.
    const regular = Arr.filter(all, (p) =>
      !Arr.contains(NOT_REGULAR, PickupType.key(p.type)) && !PickupType.isUnverified(p.type))
    // In December, next year must be published: a pickup after January. The rest of the year the
    // calendar must still run ahead (a pickup more than two weeks out), so January isn't "this year only".
    // A dated switch moves the bar to this collector's own window in the municipality (see `reach`).
    const outcome = CoreTesting.calendarOf(regular, today, CoreTesting.windowAt(calendar.collectors, at))
    stopped.push(CoreTesting.stoppedTypes(regular, today, CoreTesting.windowAt(calendar.collectors, at)))
    if (outcome === "noSchedule") return outcome
    // The last regular pickup listed: how far the calendar reaches (a date, never an address).
    last.push(Arr.reduce(regular, "", (max, p) => p.date > max ? p.date : max))
    // Which bins a short calendar has (type keys only): tells a real gap from a stray round.
    if (outcome === "thisYearOnly") shortTypes.push(...Arr.map(regular, (p) => PickupType.key(p.type)))
    return outcome
  }).pipe(
    Effect.catch((error): Effect.Effect<Outcome> => {
      const missed: Outcome = sampled.hasSuffix || error._tag === "AmbiguousAddress" ? "missedSuffix" : "missedPlain"
      // A collector's failure carries its reason and detail (`upstreamError: fetchAddress: rejected (code 164, …)`),
      // never an address, so the night's line says which code Ximmio sent (see `.github/live-check.md`).
      const failed: Outcome = error instanceof CollectorUnavailable ? LiveOutcome.failed(error) : `failed:${error._tag}`
      return Effect.succeed(error._tag === "AddressNotFound" || error._tag === "AmbiguousAddress" ? missed : failed)
    })
  )

/** `KLIKO_LIVE_SAMPLES` homes per municipality (6 nightly, 30 or more to admit): read here too, for the test's timeout. */
const SAMPLES = Number(process.env["KLIKO_LIVE_SAMPLES"] ?? "4")

/** The first sample's time limit, growing with the sample (`LiveSample.firstLimit`: 180 s for six homes); a recheck gets its own. */
const FIRST_LIMIT = LiveSample.firstLimit(SAMPLES)
const RECHECK_LIMIT = LiveSample.recheckLimit(5_000)

/** Every rule but next year's pickups (see `judge.ts`): these fail at once, on the first sample and on a recheck. */
const strict = (tally: { readonly failed: ReadonlyArray<string>; readonly differentDays: ReadonlyArray<string>; readonly unknownTypes: ReadonlyArray<string> }) => {
  assert.deepStrictEqual(tally.failed, [], "no lookup failed")
  assert.deepStrictEqual(tally.differentDays, [], "Kliko shows exactly the days the tenant publishes")
  assert.deepStrictEqual(Arr.difference(tally.unknownTypes, KNOWN_UNMAPPED), [], "every dated type is mapped or known")
}

/** The earliest and latest of the rounds' `lastPickup` ranges, as one range again. */
const spanOf = (days: ReadonlyArray<string>): Array<string> =>
  days.length > 0 ? [Arr.reduce(days, "9999", (a, b) => b < a ? b : a), Arr.reduce(days, "", (a, b) => b > a ? b : a)] : []

const count = (outcomes: ReadonlyArray<Outcome>, outcome: Outcome) => Arr.filter(outcomes, (o) => o === outcome).length

/**
 * Asks about `samples` random addresses in a municipality; returns counts only. `progress` gets the counts of the
 * homes judged so far after each one (`LiveSample.judgeEach`), so a first sample cut off still says how far it got.
 */
const sample = (tenant: Tenant.Tenant, code: string, samples: number, progress: (sofar: SampleTally) => void = () => {}) =>
  Effect.gen(function*() {
    const sampled = yield* LiveSample.randomAddresses({ code }, samples)
    const unknown: Array<string> = []
    const last: Array<string> = []
    const fidelity: Array<string> = []
    const shortTypes: Array<string> = []
    const stopped: Array<ReadonlyArray<string>> = []
    const tallyOf = (outcomes: ReadonlyArray<Outcome>): SampleTally => ({
      tried: outcomes.length,
      nextYear: count(outcomes, "nextYear"),
      thisYearOnly: count(outcomes, "thisYearOnly"),
      stopped: CoreTesting.countStopped(stopped),
      noSchedule: count(outcomes, "noSchedule"),
      elsewhere: count(outcomes, "elsewhere"),
      missedPlain: count(outcomes, "missedPlain"),
      missedSuffix: count(outcomes, "missedSuffix"),
      failed: Arr.filter(outcomes, (o) => o.startsWith("failed:")),
      flaky: Arr.filter(outcomes, (o) => o.startsWith("flaky:")),
      unknownTypes: Arr.dedupe(unknown),
      lastPickup: Arr.isArrayNonEmpty(last) ? [Arr.reduce(last, "9999", (a, b) => b < a ? b : a), Arr.reduce(last, "", (a, b) => b > a ? b : a)] : [],
      thisYearOnlyTypes: Arr.dedupe(shortTypes),
      sameDaysAsPublished: Arr.filter(fidelity, (f) => f === "same").length,
      differentDays: Arr.filter(fidelity, (f) => f !== "same")
    })
    return yield* LiveSample.judgeEach(
      sampled,
      (s) => CoreTesting.retryFailedOnce(classify(tenant, s, unknown, last, fidelity, shortTypes, stopped)),
      tallyOf,
      progress
    )
  })

/** One sample's counts (`sample`): counts, lists of tags, counts by type; never an address. */
interface SampleTally {
  readonly tried: number
  readonly nextYear: number
  readonly thisYearOnly: number
  readonly stopped: Readonly<Record<string, number>>
  readonly noSchedule: number
  readonly elsewhere: number
  readonly missedPlain: number
  readonly missedSuffix: number
  readonly failed: ReadonlyArray<string>
  readonly flaky: ReadonlyArray<string>
  readonly unknownTypes: ReadonlyArray<string>
  readonly lastPickup: ReadonlyArray<string>
  readonly thisYearOnlyTypes: ReadonlyArray<string>
  readonly sameDaysAsPublished: number
  readonly differentDays: ReadonlyArray<string>
  readonly [key: string]: number | ReadonlyArray<string> | Readonly<Record<string, number>>
}

describe("the first sample hands over its counts home by home (offline, over the fakes)", () => {
  const [tenant] = Tenant.tenants
  const municipality = tenant.served[0]
  // PDOK holding four addresses, every row 0000ZZ 1; the tenant's API the in-memory Ximmio.
  const client = HttpClient.make((request, url) => {
    if (!url.hostname.endsWith("pdok.nl")) return Testing.respond([Testing.defaultData])(request, url)
    const docs = url.searchParams.get("rows") === "0" ? [] : [{ postcode: "0000ZZ", huisnummer: 1 }]
    const body = JSON.stringify({ response: { numFound: 4, start: Number(url.searchParams.get("start")), docs } })
    return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(body, { status: 200, headers: { "content-type": "application/json" } })))
  })
  const offline = Calendar.layer(collectors).pipe(
    Layer.provide(Ximmio.layerTest()),
    Layer.provide(ResponseCache.layerNone),
    Layer.provide(CoreTesting.layerLocator(municipality === undefined ? {} : { "0000ZZ": [municipality] })),
    Layer.merge(Layer.succeed(HttpClient.HttpClient, client))
  )

  it.effect("after each home the counts of the homes judged so far, the last the sample's own", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-20T11:00:00Z")))
      const seen: Array<LiveSample.Tally> = []
      const tally = yield* sample(tenant, municipality?.code ?? "", 3, (sofar) => seen.push(sofar))
      assert.deepStrictEqual(seen.map((t) => t["tried"]), [0, 1, 2, 3])
      assert.deepStrictEqual(seen.at(-1), tally)
      assert.strictEqual(tally.nextYear, 3, "the fake's home has next year's days, so the sample was really judged")
    }).pipe(Effect.provide(offline)))
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: every served municipality", () => {
  const cases = Arr.flatMap(Tenant.tenants, (tenant) => Arr.map(tenant.served, (m) => [tenant, m] as const))

  it.live.each(cases)("%s: %s", ([tenant, municipality]) =>
    Effect.gen(function*() {
      const samples = yield* LiveSample.samplesWanted
      // Cut off, it writes the homes judged so far, marked incomplete, and fails (`LiveSample.firstSample`).
      const tally = yield* LiveSample.firstSample(
        samples,
        FIRST_LIMIT,
        (progress) => sample(tenant, municipality.code, samples, progress),
        (line) => LiveSample.report({ tenant: tenant.id, code: municipality.code, ...line })
      )
      // Counts only: one JSON line per municipality (and one per recheck), for VERIFICATION.md.
      LiveSample.report({ tenant: tenant.id, code: municipality.code, ...tally })
      strict(tally)
      // Next year's pickups: a nightly sample with no home that has them earns one recheck (see judge.ts).
      const judgement = yield* judgeWithRecheck({
        asked: samples,
        first: tally,
        draw: (n) => sample(tenant, municipality.code, n),
        checkRecheck: (rounds) => {
          // Combining rounds joins their `lastPickup` ranges; it is one range again here.
          const recheck = { ...rounds, lastPickup: spanOf(rounds.lastPickup) }
          LiveSample.report({ tenant: tenant.id, code: municipality.code, recheck: true, ...recheck })
          strict(recheck)
        }
      }).pipe(Effect.timeout(RECHECK_LIMIT))
      assert.strictEqual(judgement, "pass", judgementMessage(judgement))
    }).pipe(Effect.provide(stack)), FIRST_LIMIT + RECHECK_LIMIT + 10_000)
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: excluded municipalities", () => {
  const cases = Arr.flatMap(Tenant.tenants, (tenant) => Arr.map(tenant.excluded, (e) => [tenant, e.municipality] as const))

  it.live.each(cases)("%s: %s is never asked", ([, municipality]) =>
    Effect.gen(function*() {
      const calendar = yield* Calendar.Calendar
      // Drawn again when a draw comes back empty: some PDOK addresses have no postcode (about 6% in Helmond).
      const sampled = yield* LiveSample.someAddress({ code: municipality.code })
      // Reduced to a tag first: a surprise success would otherwise print the address.
      const outcome = yield* calendar.resolve(sampled.input).pipe(
        Effect.as("resolved"),
        Effect.catch((error) => Effect.succeed(error._tag))
      )
      assert.strictEqual(outcome, "NotCovered")
    }).pipe(Effect.provide(stack)), 60_000)
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: dated ACV rechecks", () => {
  const underTest = Arr.flatMap(Tenant.tenants, (tenant) => Arr.map(tenant.served, (m) => m.code))

  it.live.each(pendingRechecks(underTest))("$name: recheck after $after", ({ name, code, after, survey }) =>
    Effect.gen(function*() {
      const due = recheckDue(after, yield* PlainDate.today())
      PublicationWatch.remind({ watch: `${name} recheck after ${after}`, code, due })
      assert.isFalse(due, `due: survey ${survey} for ${name} (see .github/live-check.md)`)
    }))
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1" || process.env["KLIKO_LIVE_POSTCODE"] === undefined)(
  "live: your own address",
  () => {
    it.live("resolves it and decodes a year of pickups", () =>
      Effect.gen(function*() {
        const postCode = yield* Config.String("KLIKO_LIVE_POSTCODE")
        const houseNumber = yield* Config.String("KLIKO_LIVE_HOUSE_NUMBER")
        const houseLetter = yield* Config.String("KLIKO_LIVE_HOUSE_LETTER").pipe(Config.withDefault(""))
        const calendar = yield* Calendar.Calendar
        const at = yield* calendar.resolve({ postCode, houseNumber, houseLetter })
        const today = yield* PlainDate.today()
        const pickups = yield* calendar.pickups(at, { from: today, to: PlainDate.addDays(today, 365) })
        yield* Effect.log("live own address", { collector: at.collector.id, count: pickups.length })
        assert.isTrue(pickups.length > 0, "a year ahead has pickups")
      }).pipe(Effect.provide(stack)), 30_000)
  }
)

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: the API's own answers", () => {
  it.live("answers an unknown address with an empty dataList", () =>
    Effect.gen(function*() {
      const api = (yield* Ximmio).forTenant(Tenant.tenants[0])
      // 0000ZZ cannot exist: Dutch postcodes start at 1000.
      const query = yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" }))
      const error = yield* Effect.flip(api.fetchAddress(query))
      assert.strictEqual(error._tag, "AddressNotFound")
    }).pipe(Effect.provide(sdk)), 30_000)

  it.live.each(Arr.filter(Tenant.tenants, (t) => t.refusesUnknown !== undefined))("%s: an unknown address is still not found, not an outage", (tenant) =>
    Effect.gen(function*() {
      const query = yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" }))
      const error = yield* Effect.flip((yield* Ximmio).forTenant(tenant).fetchAddress(query))
      assert.strictEqual(error._tag, "AddressNotFound")
    }).pipe(Effect.provide(sdk)), 30_000)
})
