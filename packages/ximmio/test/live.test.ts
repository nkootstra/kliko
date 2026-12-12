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
import { appendFileSync } from "node:fs"
import { Address, Calendar, PickupType, PlainDate, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import { Pdok } from "@kliko/pdok"
import * as Arr from "effect/Array"
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Random from "effect/Random"
import * as Schema from "effect/Schema"
import { collectors, Tenant, Ximmio } from "../src/index.ts"

const http = FetchHttpClient.layer
const sdk = Ximmio.layer.pipe(Layer.provide(http))
const stack = Calendar.layer(collectors).pipe(
  Layer.provide(ResponseCache.layerNone),
  Layer.provide(Pdok.layer().pipe(Layer.provide(http))),
  Layer.provideMerge(sdk),
  Layer.provideMerge(http)
)

const AddressDocs = Schema.Struct({
  response: Schema.Struct({
    numFound: Schema.Number,
    docs: Schema.Array(Schema.Struct({
      postcode: Schema.optionalKey(Schema.String),
      huisnummer: Schema.optionalKey(Schema.Number),
      huisletter: Schema.optionalKey(Schema.String),
      huisnummertoevoeging: Schema.optionalKey(Schema.String)
    }))
  })
})

const addressSearch = (code: string, rows: number, start: number) =>
  HttpClientRequest.get(Pdok.BASE_URL).pipe(
    HttpClientRequest.setUrlParams({
      q: "*",
      fq: ["type:adres", `gemeentecode:${code}`],
      fl: "postcode,huisnummer,huisletter,huisnummertoevoeging",
      rows: String(rows),
      start: String(start)
    })
  )

interface Sampled {
  readonly input: Address.AddressInput
  /** Whether the address has a house letter or addition: counted apart, never printed. */
  readonly hasSuffix: boolean
}

/** One random address in the municipality, from PDOK. PDOK pages stop at 10,000. */
const randomAddress = (code: string): Effect.Effect<Option.Option<Sampled>, unknown, HttpClient.HttpClient> =>
  Effect.gen(function*() {
    const client = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk)
    const read = (request: HttpClientRequest.HttpClientRequest) =>
      Effect.flatMap(client.execute(request), HttpClientResponse.schemaBodyJson(AddressDocs))
    const total = (yield* read(addressSearch(code, 0, 0))).response.numFound
    const start = yield* Random.nextIntBetween(0, Math.min(total, 10_000))
    const [doc] = (yield* read(addressSearch(code, 1, start))).response.docs
    if (doc?.postcode === undefined || doc.huisnummer === undefined) return Option.none()
    return Option.some({
      input: {
        postCode: doc.postcode,
        houseNumber: doc.huisnummer,
        houseLetter: doc.huisletter ?? "",
        addition: doc.huisnummertoevoeging ?? ""
      },
      hasSuffix: doc.huisletter !== undefined || doc.huisnummertoevoeging !== undefined
    })
  })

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
  | `failed:${string}` // anything else, by error tag, twice in a row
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
  sampled: Sampled,
  unknown: Array<string>,
  last: Array<string>,
  fidelity: Array<string>,
  shortTypes: Array<string>
) =>
  Effect.gen(function*() {
    const calendar = yield* Calendar.Calendar
    const today = yield* PlainDate.today()
    const at = yield* calendar.resolve(sampled.input)
    if (at.collector.id !== tenant.id) return "elsewhere" satisfies Outcome
    const to = PlainDate.addDays(today, 400)
    const pickups = yield* calendar.pickups(at, { from: today, to })
    // Every day the tenant publishes, and no other: compared with its raw API.
    const shown = Arr.dedupe(Arr.sort(Arr.map(pickups, (p) => p.date), Order.String))
    fidelity.push(CoreTesting.compareDays(yield* publishedDays(tenant, at, today, to), shown))
    // Dated types no rule maps: Kliko can't say whether each is a bin to put out, so each must be looked at.
    unknown.push(...Arr.map(Arr.filter(pickups, (p) => PickupType.PickupType.guards.Unknown(p.type)), (p) => PickupType.key(p.type)))
    // Only regular bins count, as in the other platforms' checks: a home whose only entries are a
    // Christmas-tree round, branches, textiles or a drop-off truck has no kerbside collection of its own.
    const regular = Arr.filter(pickups, (p) =>
      !Arr.contains(NOT_REGULAR, PickupType.key(p.type)) && !PickupType.isUnverified(p.type))
    if (regular.length === 0) return "noSchedule" satisfies Outcome
    // The last regular pickup listed: how far the calendar reaches (a date, never an address).
    last.push(Arr.reduce(regular, "", (max, p) => p.date > max ? p.date : max))
    // In December, next year must be published: a pickup after January. The rest of the year the
    // calendar must still run ahead (a pickup more than two weeks out), so January isn't "this year only".
    const year = Number(today.slice(0, 4))
    const reach = today.slice(5) >= "12-01" ? `${year + 1}-01-31` : PlainDate.addDays(today, 14)
    if (Arr.some(regular, (p) => p.date > reach)) return "nextYear" satisfies Outcome
    // Which bins a short calendar has (type keys only): tells a real gap from a stray round.
    shortTypes.push(...Arr.map(regular, (p) => PickupType.key(p.type)))
    return "thisYearOnly" satisfies Outcome
  }).pipe(
    Effect.catch((error): Effect.Effect<Outcome> => {
      const missed: Outcome = sampled.hasSuffix || error._tag === "AmbiguousAddress" ? "missedSuffix" : "missedPlain"
      const failed: Outcome = `failed:${error._tag}`
      return Effect.succeed(error._tag === "AddressNotFound" || error._tag === "AmbiguousAddress" ? missed : failed)
    })
  )

const count = (outcomes: ReadonlyArray<Outcome>, outcome: Outcome) => Arr.filter(outcomes, (o) => o === outcome).length

/** Asks about `samples` random addresses in a municipality; returns counts only. */
const sample = (tenant: Tenant.Tenant, code: string, samples: number) =>
  Effect.gen(function*() {
    const sampled = yield* Effect.forEach(Arr.makeBy(samples, () => code), (c) =>
      randomAddress(c).pipe(Effect.orElseSucceed(() => Option.none<Sampled>())))
    const unknown: Array<string> = []
    const last: Array<string> = []
    const fidelity: Array<string> = []
    const shortTypes: Array<string> = []
    const outcomes = yield* Effect.forEach(Arr.getSomes(sampled), (s) => CoreTesting.retryFailedOnce(classify(tenant, s, unknown, last, fidelity, shortTypes)))
    return {
      tried: outcomes.length,
      nextYear: count(outcomes, "nextYear"),
      thisYearOnly: count(outcomes, "thisYearOnly"),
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
    }
  })

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: every served municipality", () => {
  const cases = Arr.flatMap(Tenant.tenants, (tenant) => Arr.map(tenant.served, (m) => [tenant, m] as const))

  it.live.each(cases)("%s: %s", ([tenant, municipality]) =>
    Effect.gen(function*() {
      const samples = yield* Config.Int("KLIKO_LIVE_SAMPLES").pipe(Config.withDefault(4))
      const tally = yield* sample(tenant, municipality.code, samples)
      // Counts only: one JSON line per municipality, for VERIFICATION.md.
      const report = process.env["KLIKO_LIVE_REPORT"]
      if (report !== undefined) {
        appendFileSync(report, `${JSON.stringify({ tenant: tenant.id, code: municipality.code, ...tally })}\n`)
      }
      assert.deepStrictEqual(tally.failed, [], "no lookup failed")
      assert.deepStrictEqual(tally.differentDays, [], "Kliko shows exactly the days the tenant publishes")
      assert.deepStrictEqual(Arr.difference(tally.unknownTypes, KNOWN_UNMAPPED), [], "every dated type is mapped or known")
      assert.isAbove(tally.nextYear, 0, "random addresses here resolve at this tenant with next year's pickups")
      assert.strictEqual(tally.thisYearOnly, 0, "every address with a schedule has next year's pickups")
    }).pipe(Effect.provide(stack)), 180_000)
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: excluded municipalities", () => {
  const cases = Arr.flatMap(Tenant.tenants, (tenant) => Arr.map(tenant.excluded, (e) => [tenant, e.municipality] as const))

  it.live.each(cases)("%s: %s is never asked", ([, municipality]) =>
    Effect.gen(function*() {
      const calendar = yield* Calendar.Calendar
      const sampled = yield* Effect.flatMap(randomAddress(municipality.code), Effect.fromOption)
      // Reduced to a tag first: a surprise success would otherwise print the address.
      const outcome = yield* calendar.resolve(sampled.input).pipe(
        Effect.as("resolved"),
        Effect.catch((error) => Effect.succeed(error._tag))
      )
      assert.strictEqual(outcome, "NotCovered")
    }).pipe(Effect.provide(stack)), 60_000)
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
})
