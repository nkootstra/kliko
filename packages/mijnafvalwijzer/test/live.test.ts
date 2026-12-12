/**
 * Contract test against the real site: the proof behind the registry, and the
 * canary for upstream drift. Skipped unless `KLIKO_LIVE=1`.
 *
 * For every served municipality it picks random addresses from PDOK at run
 * time and asks the full stack (PDOK locator, the MijnAfvalwijzer collectors)
 * about them. Addresses are never written down or logged: only counts are,
 * and the collector's own labels for types no rule covers (a label such as
 * "Grofvuil" is the collector's, not the resident's).
 *
 *   KLIKO_LIVE=1 bun run test
 *   KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=8 bun run test               # more addresses per municipality
 *   KLIKO_LIVE=1 KLIKO_LIVE_REPORT=/tmp/maw.jsonl ...             # counts per municipality, one JSON line each
 *   KLIKO_LIVE=1 KLIKO_LIVE_CODES=0014,0758 ...                   # also survey these CBS codes (candidates)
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
import * as Random from "effect/Random"
import * as Schema from "effect/Schema"
import { collectorsFor, MawPickupType, MijnAfvalwijzer, MijnAfvalwijzerConfig, Page, Registry } from "../src/index.ts"

const http = FetchHttpClient.layer
const sdk = MijnAfvalwijzer.layer.pipe(Layer.provide(http))

/** Candidates to survey, as one served entry each, so the same stack answers for them. */
const candidates: ReadonlyArray<Registry.Entry> = Arr.map(
  Arr.filter((process.env["KLIKO_LIVE_CODES"] ?? "").split(","), (code) => /^\d{4}$/.test(code)),
  (code) =>
    Schema.decodeSync(Registry.Entry)({
      ...Arr.headNonEmpty(Registry.entries),
      id: `candidate${code.replace(/\d/g, (d) => "abcdefghij"[Number(d)] ?? "")}`,
      name: `Candidate ${code}`,
      served: [{ code, name: code }],
      types: {}
    })
)
const entries: Arr.NonEmptyReadonlyArray<Registry.Entry> = Arr.appendAll(Registry.entries, candidates)
const stack = Calendar.layer(collectorsFor(entries)).pipe(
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
  | "nextYear" // resolved here; regular pickups after January next year
  | "thisYearOnly" // resolved here; pickups, but none next calendar year
  | "noSchedule" // resolved here; no regular bin pickups (no kerbside collection)
  | "elsewhere" // resolved at another collector
  | "missedPlain" // not found, no letter or addition
  | "missedSuffix" // not found or ambiguous, with a letter or addition
  | `failed:${string}` // anything else, by error tag, twice in a row
  | `flaky:${string}` // failed once, then answered: reported, not failing

const NOT_REGULAR: ReadonlyArray<string> = ["TREE", "BRANCHES", "TEXTILE", "MOBILE_DROP_OFF"]

/**
 * The `code|label` pairs on an address's page that no rule covers. The id is
 * the page path; the page is read again here (test only) because the
 * calendar keeps the label, not the code.
 */
const unknownPairs = (entry: Registry.Entry, id: string) =>
  Effect.gen(function*() {
    const client = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk)
    const html = yield* Effect.flatMap(client.get(`${MijnAfvalwijzerConfig.HOST}${id}`), (r) => r.text)
    const page = yield* Schema.decodeEffect(Page.PageFromHtml)(html)
    return Arr.dedupe(Arr.flatMap(page.entries, (e) =>
      Option.match(MawPickupType.fromEntry(e, entry.types), {
        onNone: () => [],
        onSome: (type) => PickupType.PickupType.guards.Unknown(type) ? [`${e.code}|${e.label}`] : []
      })))
  }).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))

const classify = (deployment: Registry.Entry, sampled: Sampled, seen: Array<string>) =>
  Effect.gen(function*() {
    const calendar = yield* Calendar.Calendar
    const today = yield* PlainDate.today()
    const at = yield* calendar.resolve(sampled.input)
    if (at.collector.id !== deployment.id) return "elsewhere" satisfies Outcome
    const pickups = yield* calendar.pickups(at, { from: today, to: PlainDate.addDays(today, 400) })
    seen.push(...(yield* unknownPairs(deployment, at.address.id)))
    // Only regular bins count: an address whose only entries are a Christmas tree or branch round,
    // a textile run or a mobile drop-off truck has no kerbside collection of its own.
    // An Unknown type is never proof of a collection: only mapped bins count.
    const regular = Arr.filter(pickups, (p) =>
      !Arr.contains(NOT_REGULAR, PickupType.key(p.type)) && !PickupType.PickupType.guards.Unknown(p.type))
    if (regular.length === 0) return "noSchedule" satisfies Outcome
    // A page that shows only the first days of next year proves nothing: next year counts as
    // published only with a pickup after January.
    // In December, next year must be published: a pickup after January. The rest of the year the
    // calendar must still run ahead (a pickup more than two weeks out), so January isn't "this year only".
    const year = Number(today.slice(0, 4))
    const reach = today.slice(5) >= "12-01" ? `${year + 1}-01-31` : PlainDate.addDays(today, 14)
    return (Arr.some(regular, (p) => p.date > reach) ? "nextYear" : "thisYearOnly") satisfies Outcome
  }).pipe(
    Effect.catch((error): Effect.Effect<Outcome> => {
      // Our own fixed wording, never page content: safe to count.
      if (error._tag === "CollectorUnavailable") return Effect.succeed(`failed:${error.detail}` satisfies Outcome)
      const missed: Outcome = sampled.hasSuffix || error._tag === "AmbiguousAddress" ? "missedSuffix" : "missedPlain"
      const failed: Outcome = `failed:${error._tag}`
      return Effect.succeed(error._tag === "AddressNotFound" || error._tag === "AmbiguousAddress" ? missed : failed)
    })
  )

const count = (outcomes: ReadonlyArray<Outcome>, outcome: Outcome) => Arr.filter(outcomes, (o) => o === outcome).length

/** Asks about `samples` random addresses in a municipality; returns counts only. */
const sample = (deployment: Registry.Entry, code: string, samples: number) =>
  Effect.gen(function*() {
    const seen: Array<string> = []
    const sampled = yield* Effect.forEach(Arr.makeBy(samples, () => code), (c) =>
      randomAddress(c).pipe(Effect.orElseSucceed(() => Option.none<Sampled>())))
    const outcomes = yield* Effect.forEach(Arr.getSomes(sampled), (s) => CoreTesting.retryFailedOnce(classify(deployment, s, seen)), { concurrency: 2 })
    return {
      tried: outcomes.length,
      withSuffix: Arr.filter(Arr.getSomes(sampled), (x) => x.hasSuffix).length,
      nextYear: count(outcomes, "nextYear"),
      thisYearOnly: count(outcomes, "thisYearOnly"),
      noSchedule: count(outcomes, "noSchedule"),
      elsewhere: count(outcomes, "elsewhere"),
      missedPlain: count(outcomes, "missedPlain"),
      missedSuffix: count(outcomes, "missedSuffix"),
      failed: Arr.filter(outcomes, (o) => o.startsWith("failed:")),
      flaky: Arr.filter(outcomes, (o) => o.startsWith("flaky:")),
      unknownPairs: Arr.dedupe(seen)
    }
  })

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: every served municipality", () => {
  const cases = Arr.flatMap(entries, (entry) => Arr.map(entry.served, (m) => [entry, m] as const))

  it.live.each(cases)("%s: %s", ([deployment, municipality]) =>
    Effect.gen(function*() {
      const samples = yield* Config.Int("KLIKO_LIVE_SAMPLES").pipe(Config.withDefault(4))
      const tally = yield* sample(deployment, municipality.code, samples)
      // Counts only: one JSON line per municipality, for VERIFICATION.md.
      const report = process.env["KLIKO_LIVE_REPORT"]
      if (report !== undefined) {
        appendFileSync(report, `${JSON.stringify({ entry: deployment.id, code: municipality.code, ...tally })}\n`)
      }
      assert.deepStrictEqual(tally.failed, [], "no lookup failed")
      assert.isAbove(tally.nextYear, 0, "random addresses here resolve with next year's pickups")
      // MijnAfvalwijzer leaves the odd household without next year's calendar in December
      // (about 1 in 200 across the platform). The rule here, agreed for this platform: at most
      // 1 in 30 sampled homes with a calendar may lack next year (see VERIFICATION.md).
      assert.isAtMost(tally.thisYearOnly * 30, tally.nextYear + tally.thisYearOnly, "next year is published for nearly every home")
    }).pipe(Effect.provide(stack)), 180_000)
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: excluded municipalities", () => {
  const servedCodes = Arr.flatMap(entries, (e) => Arr.map(e.served, (m) => m.code))
  const cases = Arr.flatMap(Registry.entries, (entry) => Arr.map(entry.excluded, (e) => [entry, e.municipality] as const))

  it.live.each(cases)("%s: %s never reaches the entry that leaves it out", ([entry, municipality]) =>
    Effect.gen(function*() {
      const calendar = yield* Calendar.Calendar
      // PDOK sometimes returns no address for a random offset: draw again rather than fail.
      const sampled = yield* randomAddress(municipality.code).pipe(Effect.flatMap(Effect.fromOption), Effect.retry({ times: 3 }))
      // Reduced to a tag or collector id first: a surprise success would otherwise print the address.
      const outcome = yield* calendar.resolve(sampled.input).pipe(
        Effect.map((at) => `resolved:${at.collector.id}`),
        Effect.catch((error) => Effect.succeed(error._tag))
      )
      assert.notStrictEqual(outcome, `resolved:${entry.id}`)
      if (!Arr.contains(servedCodes, municipality.code)) assert.strictEqual(outcome, "NotCovered")
    }).pipe(Effect.provide(stack)), 60_000)
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: the site's own answers", () => {
  it.live("an unknown address is AddressNotFound", () =>
    Effect.gen(function*() {
      const api = (yield* MijnAfvalwijzer).forEntry(Arr.headNonEmpty(Registry.entries))
      // 0000ZZ cannot exist: Dutch postcodes start at 1000.
      const query = yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" }))
      const error = yield* Effect.flip(api.findAddresses(query))
      assert.strictEqual(error._tag, "AddressNotFound")
    }).pipe(Effect.provide(sdk)), 30_000)

  it.live("a unit that does not exist is not confirmed", () =>
    Effect.gen(function*() {
      const api = (yield* MijnAfvalwijzer).forEntry(Arr.headNonEmpty(Registry.entries))
      const code = "0772" // Eindhoven, served by Cure
      const sampled = yield* randomAddress(code).pipe(Effect.flatMap(Effect.fromOption), Effect.retry({ times: 3 }))
      // No real address has the addition ZZ9: the site must not answer for it.
      const query = yield* Effect.orDie(Address.toQuery({ postCode: sampled.input.postCode, houseNumber: sampled.input.houseNumber, addition: "ZZ9" }))
      const outcome = yield* api.findAddresses(query).pipe(Effect.map(() => "found"), Effect.catch((e) => Effect.succeed(e._tag)))
      assert.strictEqual(outcome, "AddressNotFound")
    }).pipe(Effect.provide(Layer.merge(sdk, http))), 30_000)
})
