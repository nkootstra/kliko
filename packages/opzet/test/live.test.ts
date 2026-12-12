/**
 * Contract test against the real APIs: the proof behind the registry, and the
 * canary for upstream drift. Skipped unless `KLIKO_LIVE=1`.
 *
 * For every served municipality it picks random addresses from PDOK at run
 * time and asks the full stack (PDOK locator, every Opzet deployment) about
 * them. Addresses are never written down or logged: only counts are.
 *
 *   KLIKO_LIVE=1 bun run test
 *   KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=8 bun run test     # more addresses per municipality
 *   KLIKO_LIVE=1 KLIKO_LIVE_REPORT=/tmp/opzet.jsonl ... # counts per municipality, one JSON line each
 *   KLIKO_LIVE=1 KLIKO_LIVE_CANDIDATES=prezero:0226,0275 ... # survey candidate municipalities at a deployment
 *
 * Your own address is checked by the Ximmio live test only when it is in a
 * Ximmio municipality; this stack answers for Opzet municipalities alone.
 */
import { assert, describe, it } from "@effect/vitest"
import { appendFileSync } from "node:fs"
import { Address, Calendar, Municipality, PickupType, PlainDate, ResponseCache, Testing as CoreTesting } from "@kliko/core"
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
import * as Random from "effect/Random"
import * as Schema from "effect/Schema"
import { collectors, collectorsFor, Deployment, Opzet } from "../src/index.ts"

const http = FetchHttpClient.layer
const sdk = Opzet.layer.pipe(Layer.provide(http))
const stackOver = (over: typeof collectors) =>
  Calendar.layer(over).pipe(
    Layer.provide(ResponseCache.layerNone),
    Layer.provide(Pdok.layer().pipe(Layer.provide(http))),
    Layer.provideMerge(sdk),
    Layer.provideMerge(http)
  )
const stack = stackOver(collectors)

/**
 * Candidates to survey, `deployment:code,code;deployment:code`: each is asked
 * at that deployment alone (so a municipality another collector serves can be
 * compared), and reported like a served one. Never a proof of "elsewhere".
 */
const candidates: ReadonlyArray<readonly [Deployment.Deployment, string]> = Arr.flatMap(
  (process.env["KLIKO_LIVE_CANDIDATES"] ?? "").split(";"),
  (group) => {
    const [id = "", codes = ""] = group.split(":")
    const deployment = Arr.findFirst(Deployment.deployments, (d) => d.id === id)
    return deployment._tag === "None"
      ? []
      : Arr.map(Arr.filter(codes.split(","), (c) => /^\d{4}$/.test(c)), (code) => [deployment.value, code] as const)
  }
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
  | "nextYear" // resolved at the deployment; regular pickups after January next year
  | "thisYearOnly" // resolved at the deployment; pickups, but none next calendar year
  | "noSchedule" // resolved at the deployment; no regular bin pickups (no kerbside collection)
  | "elsewhere" // resolved at another deployment
  | "missedPlain" // not found, no letter or addition
  | "missedSuffix" // not found or ambiguous, with a letter or addition
  | `failed:${string}` // anything else, by error tag, twice in a row
  | `flaky:${string}` // failed once, then answered: reported, not failing

const NOT_REGULAR: ReadonlyArray<string> = ["TREE", "BRANCHES", "TEXTILE", "MOBILE_DROP_OFF"]

const classify = (deployment: Deployment.Deployment, sampled: Sampled, last: Array<string>, unknown: Array<string>, thisYear: Array<number>) =>
  Effect.gen(function*() {
    const calendar = yield* Calendar.Calendar
    const today = yield* PlainDate.today()
    const at = yield* calendar.resolve(sampled.input)
    if (at.collector.id !== deployment.id) return "elsewhere" satisfies Outcome
    const pickups = yield* calendar.pickups(at, { from: today, to: PlainDate.addDays(today, 400) })
    // Dated streams no icon maps: each counts as a bin to put out, so each must be looked at.
    unknown.push(...Arr.map(Arr.filter(pickups, (p) => PickupType.PickupType.guards.Unknown(p.type)), (p) => PickupType.key(p.type)))
    // Only regular bins count: an address whose only entries are a Christmas tree or branch round,
    // a textile run or a mobile drop-off truck has no kerbside collection of its own.
    // Peel en Maas's Christmas-tree drop-off stays Unknown on purpose; it isn't a bin either.
    const regular = Arr.filter(pickups, (p) =>
      !Arr.contains(NOT_REGULAR, PickupType.key(p.type)) && !/kerst/i.test(PickupType.key(p.type)))
    if (regular.length === 0) return "noSchedule" satisfies Outcome
    // The last regular pickup listed: how far the calendar reaches (a date, never an address).
    last.push(Arr.reduce(regular, "", (max, p) => p.date > max ? p.date : max))
    // Homes with a regular pickup still this year: a collector that takes over only next year has none.
    if (Arr.some(regular, (p) => p.date.slice(0, 4) === today.slice(0, 4))) thisYear.push(1)
    // Opzet's year calendars run about a week into the next year, so a pickup in early January
    // proves nothing: next year counts as published only with a pickup after January.
    // In December, next year must be published: a pickup after January. The rest of the year the
    // calendar must still run ahead (a pickup more than two weeks out), so January isn't "this year only".
    const year = Number(today.slice(0, 4))
    const reach = today.slice(5) >= "12-01" ? `${year + 1}-01-31` : PlainDate.addDays(today, 14)
    return (Arr.some(regular, (p) => p.date > reach) ? "nextYear" : "thisYearOnly") satisfies Outcome
  }).pipe(
    Effect.catch((error): Effect.Effect<Outcome> => {
      const missed: Outcome = sampled.hasSuffix || error._tag === "AmbiguousAddress" ? "missedSuffix" : "missedPlain"
      const failed: Outcome = `failed:${error._tag}`
      return Effect.succeed(error._tag === "AddressNotFound" || error._tag === "AmbiguousAddress" ? missed : failed)
    })
  )

const count = (outcomes: ReadonlyArray<Outcome>, outcome: Outcome) => Arr.filter(outcomes, (o) => o === outcome).length

/** Asks about `samples` random addresses in a municipality; returns counts only. */
const sample = (deployment: Deployment.Deployment, code: string, samples: number) =>
  Effect.gen(function*() {
    const sampled = yield* Effect.forEach(Arr.makeBy(samples, () => code), (c) =>
      randomAddress(c).pipe(Effect.orElseSucceed(() => Option.none<Sampled>())))
    const last: Array<string> = []
    const unknown: Array<string> = []
    const thisYear: Array<number> = []
    const outcomes = yield* Effect.forEach(Arr.getSomes(sampled), (s) => CoreTesting.retryFailedOnce(classify(deployment, s, last, unknown, thisYear)))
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
      withPickupsThisYear: thisYear.length,
      // The range of "last listed pickup" across homes: shows a calendar that stops early.
      lastPickup: Arr.isArrayNonEmpty(last) ? [Arr.reduce(last, "9999", (a, b) => b < a ? b : a), Arr.reduce(last, "", (a, b) => b > a ? b : a)] : []
    }
  })

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: every served municipality", () => {
  const cases = Arr.flatMap(Deployment.deployments, (deployment) => Arr.map(deployment.served, (m) => [deployment, m] as const))

  it.live.each(cases)("%s: %s", ([deployment, municipality]) =>
    Effect.gen(function*() {
      const samples = yield* Config.Int("KLIKO_LIVE_SAMPLES").pipe(Config.withDefault(4))
      const tally = yield* sample(deployment, municipality.code, samples)
      // Counts only: one JSON line per municipality, for VERIFICATION.md.
      const report = process.env["KLIKO_LIVE_REPORT"]
      if (report !== undefined) {
        appendFileSync(report, `${JSON.stringify({ deployment: deployment.id, code: municipality.code, ...tally })}\n`)
      }
      assert.deepStrictEqual(tally.failed, [], "no lookup failed")
      assert.isAbove(tally.nextYear, 0, "random addresses here resolve at this deployment with next year's pickups")
      assert.strictEqual(tally.thisYearOnly, 0, "every address with a schedule has next year's pickups")
    }).pipe(Effect.provide(stack)), 180_000)
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1" || candidates.length === 0)("live: candidate municipalities", () => {
  it.live.each(candidates)("%s: candidate %s", ([deployment, code]) => {
    const candidate: Deployment.Deployment = { ...deployment, served: [Municipality.make(code, code)], excluded: [] }
    return Effect.gen(function*() {
      const samples = yield* Config.Int("KLIKO_LIVE_SAMPLES").pipe(Config.withDefault(4))
      const tally = yield* sample(candidate, code, samples)
      const report = process.env["KLIKO_LIVE_REPORT"]
      if (report !== undefined) {
        appendFileSync(report, `${JSON.stringify({ deployment: deployment.id, code, candidate: true, ...tally })}\n`)
      }
    }).pipe(Effect.provide(stackOver(collectorsFor([candidate]))))
  }, 180_000)
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: excluded municipalities", () => {
  const servedCodes = Arr.flatMap(Deployment.deployments, (d) => Arr.map(d.served, (m) => m.code))
  const cases = Arr.flatMap(Deployment.deployments, (deployment) => Arr.map(deployment.excluded, (e) => [deployment, e.municipality] as const))

  it.live.each(cases)("%s: %s never reaches the deployment that leaves it out", ([deployment, municipality]) =>
    Effect.gen(function*() {
      const calendar = yield* Calendar.Calendar
      // PDOK sometimes returns no address for a random offset: draw again rather than fail.
      const sampled = yield* randomAddress(municipality.code).pipe(Effect.flatMap(Effect.fromOption), Effect.retry({ times: 3 }))
      // Reduced to a tag or collector id first: a surprise success would otherwise print the address.
      const outcome = yield* calendar.resolve(sampled.input).pipe(
        Effect.map((at) => `resolved:${at.collector.id}`),
        Effect.catch((error) => Effect.succeed(error._tag))
      )
      assert.notStrictEqual(outcome, `resolved:${deployment.id}`)
      // Served by nobody: told why. Served by another deployment: routed there (or not found/ambiguous there).
      if (!Arr.contains(servedCodes, municipality.code)) assert.strictEqual(outcome, "NotCovered")
      else assert.notStrictEqual(outcome, "NotCovered")
    }).pipe(Effect.provide(stack)), 60_000)
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: every deployment's own answers", () => {
  it.live.each(Deployment.deployments)("$id answers an unknown address with []", (deployment) =>
    Effect.gen(function*() {
      const api = (yield* Opzet).forDeployment(deployment)
      // 0000ZZ cannot exist: Dutch postcodes start at 1000.
      const query = yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" }))
      const error = yield* Effect.flip(api.findAddresses(query))
      assert.strictEqual(error._tag, "AddressNotFound")
    }).pipe(Effect.provide(sdk)), 30_000)
})
