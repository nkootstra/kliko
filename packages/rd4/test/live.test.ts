/**
 * Contract test against the real API: the proof behind the registry, and the
 * canary for upstream drift. Skipped unless `KLIKO_LIVE=1`.
 *
 * For every served municipality of every collector on Rd4's platform it picks
 * random addresses from PDOK at run time and asks the full stack (PDOK
 * locator, the Rd4 collectors) about them, and for Beekdaelen also addresses
 * in each of the three former municipalities (Nuth, Onderbanken, Schinnen;
 * Rd4 took over Schinnen from RWM on 1 January 2025). Every sampled home's
 * calendar is compared with Rd4's raw answer, read without the SDK.
 * Addresses are never written down or logged: only counts are, and Rd4's
 * codes for streams no rule covers.
 *
 * Rd4 allows 60 requests a minute; the test paces itself under that.
 *
 *   KLIKO_LIVE=1 bun run test
 *   KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=8 bun run test           # more addresses per municipality
 *   KLIKO_LIVE=1 KLIKO_LIVE_REPORT=/tmp/rd4.jsonl ...         # counts per municipality, one JSON line each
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
import type * as HttpClientError from "effect/http/HttpClientError"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Random from "effect/Random"
import * as Schedule from "effect/Schedule"
import * as Schema from "effect/Schema"
import { collectors, Rd4, Registry, toCollector } from "../src/index.ts"

const http = FetchHttpClient.layer
const sdk = Rd4.layer.pipe(Layer.provide(http))

/** The full stack: PDOK routes, the three collectors on Rd4's platform answer. */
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

/** Where to sample: a municipality, or one town in it (a former municipality's main town). */
interface Area {
  readonly code: string
  readonly town?: string
}

const addressSearch = (area: Area, rows: number, start: number) =>
  HttpClientRequest.get(Pdok.BASE_URL).pipe(
    HttpClientRequest.setUrlParams({
      q: "*",
      fq: ["type:adres", `gemeentecode:${area.code}`, ...(area.town === undefined ? [] : [`woonplaatsnaam:"${area.town}"`])],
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

/** One random address in the area, from PDOK. PDOK pages stop at 10,000. */
const randomAddress = (area: Area): Effect.Effect<Option.Option<Sampled>, unknown, HttpClient.HttpClient> =>
  Effect.gen(function*() {
    const client = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk)
    const read = (request: HttpClientRequest.HttpClientRequest) =>
      Effect.flatMap(client.execute(request), HttpClientResponse.schemaBodyJson(AddressDocs))
    const total = (yield* read(addressSearch(area, 0, 0))).response.numFound
    const start = yield* Random.nextIntBetween(0, Math.min(total, 10_000))
    const [doc] = (yield* read(addressSearch(area, 1, start))).response.docs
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

/** What happened to one address, as a tag: errors are reduced to their tag, so a failure never prints the address. */
type Outcome =
  | "nextYear" // resolved at the expected collector; regular pickups after January next year
  | "thisYearOnly" // resolved; pickups, but none next calendar year
  | "noSchedule" // resolved; no regular pickups at the door (shared containers)
  | "elsewhere" // resolved at another collector
  | "missedPlain" // not found, no letter or addition
  | "missedSuffix" // not found or ambiguous, with a letter or addition
  | `failed:${string}` // anything else, by error tag, twice in a row
  | `flaky:${string}` // failed once, then answered: reported, not failing

const NOT_REGULAR: ReadonlyArray<string> = ["TREE", "BRANCHES", "TEXTILE", "MOBILE_DROP_OFF", "BEST-tas"]

/** Codes no rule maps, seen and accepted as "check with your collector" (see VERIFICATION.md). None so far. */
const KNOWN_UNMAPPED: ReadonlyArray<string> = []

/**
 * Codes Kliko leaves out on purpose: pruning-waste rounds, collected only by appointment
 * (see VERIFICATION.md). The oracle's own list, not the SDK's rules.
 */
const BY_APPOINTMENT: ReadonlyArray<string> = ["pruning_waste"]

/** The oracle got a status other than a calendar (200) or a refusal (422): a 429 means the pace is too fast. */
class OracleHttpError extends Schema.TaggedError<OracleHttpError>()("OracleHttpError", { status: Schema.Number }) {}

const RawCalendar = Schema.Struct({
  data: Schema.Struct({ items: Schema.Array(Schema.Array(Schema.Struct({ date: Schema.String, type: Schema.String }))) })
})

/**
 * What each Rd4 code is in Kliko, as the oracle reads Rd4's own descriptions (see README and
 * VERIFICATION.md): its own table, not the SDK's. A code not listed here stays under its own name,
 * as Kliko shows an unmapped code.
 */
const ORACLE_KEYS: Record<string, string> = {
  residual_waste: "GREY",
  gft: "GREEN",
  paper: "PAPER",
  pmd: "PACKAGES",
  christmas_trees: "TREE",
  textile: "TEXTILE",
  best_bag: "BEST-tas"
}

/**
 * The oracle: every day and stream Rd4 publishes for an address between two dates, as `date|stream`,
 * read straight from its API with nothing of the SDK's: the request is built from the address PDOK
 * gave (not Kliko's address id), and codes are named from `ORACLE_KEYS`. Kliko must show exactly
 * these, by-appointment rounds aside. A 422 for a year is a year not published: no days.
 */
const publishedDays = (input: Address.AddressInput, from: string, to: string) =>
  Effect.gen(function*() {
    const postCode = input.postCode.replace(/\s/g, "").toUpperCase()
    const extension = `${input.houseLetter ?? ""}${input.addition ?? ""}`
    const client = (yield* HttpClient.HttpClient).pipe(
      HttpClient.mapRequest(HttpClientRequest.setHeader("Accept", "application/json"))
    )
    const years = Arr.range(Number(from.slice(0, 4)), Number(to.slice(0, 4)))
    const lists = yield* Effect.forEach(years, (year) =>
      client.get("https://data.rd4.nl/api/v1/waste-calendar", {
        urlParams: {
          postal_code: `${postCode.slice(0, 4)} ${postCode.slice(4)}`,
          house_number: String(input.houseNumber),
          ...(extension === "" ? {} : { house_number_extension: extension }),
          year: String(year)
        }
      }).pipe(
        Effect.flatMap((response): Effect.Effect<ReadonlyArray<{ readonly date: string; readonly type: string }>, OracleHttpError | HttpClientError.HttpClientError | Schema.SchemaError> =>
          response.status === 422
            ? Effect.succeed([])
            : response.status !== 200
            ? Effect.fail(new OracleHttpError({ status: response.status }))
            : Effect.map(HttpClientResponse.schemaBodyJson(RawCalendar)(response), (body) => Arr.flatten(body.data.items))
        ),
        // Over Rd4's limit: wait for the minute to pass, as the SDK does (up to twice), rather than fail.
        Effect.retry({
          while: (e) => e._tag === "OracleHttpError" && e.status === 429,
          schedule: Schedule.spaced("20 seconds"),
          times: 2
        })
      ))
    const kept = Arr.filter(Arr.flatten(lists), (e) => e.date >= from && e.date <= to && !Arr.contains(BY_APPOINTMENT, e.type))
    return Arr.dedupe(Arr.map(kept, (e) => `${e.date}|${ORACLE_KEYS[e.type] ?? e.type}`))
  })

const classify = (collectorId: string, sampled: Sampled, seen: Array<string>, fidelity: Array<string>) =>
  Effect.gen(function*() {
    const calendar = yield* Calendar.Calendar
    const today = yield* PlainDate.today()
    const at = yield* calendar.resolve(sampled.input)
    if (at.collector.id !== collectorId) return "elsewhere" satisfies Outcome
    const to = PlainDate.addDays(today, 400)
    const pickups = yield* calendar.pickups(at, { from: today, to })
    // Every day and stream Rd4 publishes, and no other: compared with its raw API.
    const shown = Arr.dedupe(Arr.map(pickups, (p) => `${p.date}|${PickupType.key(p.type)}`))
    fidelity.push(CoreTesting.compareDays(yield* publishedDays(sampled.input, today, to), shown))
    seen.push(...Arr.map(Arr.filter(pickups, (p) => PickupType.PickupType.guards.Unknown(p.type)), (p) => PickupType.key(p.type)))
    // Only regular bins count: a tree round, the BEST-tas or an unknown stream is never proof of a collection.
    const regular = Arr.filter(pickups, (p) =>
      !Arr.contains(NOT_REGULAR, PickupType.key(p.type)) && !PickupType.PickupType.guards.Unknown(p.type))
    if (regular.length === 0) return "noSchedule" satisfies Outcome
    // In December, next year must be published: a pickup after January. The rest of the year the
    // calendar must still run ahead (a pickup more than two weeks out).
    const year = Number(today.slice(0, 4))
    const reach = today.slice(5) >= "12-01" ? `${year + 1}-01-31` : PlainDate.addDays(today, 14)
    return (Arr.some(regular, (p) => p.date > reach) ? "nextYear" : "thisYearOnly") satisfies Outcome
  }).pipe(
    Effect.catch((error): Effect.Effect<Outcome> => {
      // Our own fixed wording, never response content: safe to count.
      if (error._tag === "CollectorUnavailable") return Effect.succeed(`failed:${error.detail}` satisfies Outcome)
      if (error._tag === "OracleHttpError") return Effect.succeed(`failed:oracle HTTP ${error.status}` satisfies Outcome)
      const missed: Outcome = sampled.hasSuffix || error._tag === "AmbiguousAddress" ? "missedSuffix" : "missedPlain"
      const failed: Outcome = `failed:${error._tag}`
      return Effect.succeed(error._tag === "AddressNotFound" || error._tag === "AmbiguousAddress" ? missed : failed)
    })
  )

const count = (outcomes: ReadonlyArray<Outcome>, outcome: Outcome) => Arr.filter(outcomes, (o) => o === outcome).length

/** About five requests per address, and the PDOK draw; Rd4 allows 60 a minute, counted on its side. */
const PACE = "9 seconds"

/** Asks about `samples` random addresses in an area, one at a time; returns counts only. */
const sample = (collectorId: string, area: Area, samples: number) =>
  Effect.gen(function*() {
    const seen: Array<string> = []
    const fidelity: Array<string> = []
    const sampled = yield* Effect.forEach(Arr.makeBy(samples, () => area), (a) =>
      randomAddress(a).pipe(Effect.orElseSucceed(() => Option.none<Sampled>())))
    const outcomes = yield* Effect.forEach(Arr.getSomes(sampled), (s) =>
      CoreTesting.retryFailedOnce(classify(collectorId, s, seen, fidelity)).pipe(Effect.tap(() => Effect.sleep(PACE))))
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
      unknownTypes: Arr.dedupe(seen),
      sameDaysAsPublished: Arr.filter(fidelity, (f) => f === "same").length,
      differentDays: Arr.filter(fidelity, (f) => f !== "same")
    }
  })

const samplesWanted = Config.Int("KLIKO_LIVE_SAMPLES").pipe(Config.withDefault(4))
const timeoutFor = (samples: number) => 120_000 + samples * 20_000
const SAMPLES = Number(process.env["KLIKO_LIVE_SAMPLES"] ?? "4")

/** Counts only: one JSON line per municipality, for VERIFICATION.md and the nightly summary. */
const report = (line: Record<string, unknown>) => {
  const file = process.env["KLIKO_LIVE_REPORT"]
  if (file !== undefined) appendFileSync(file, `${JSON.stringify({ entry: "rd4", ...line })}\n`)
}

type Tally = Effect.Success<ReturnType<typeof sample>>

const proven = (tally: Tally) => {
  assert.deepStrictEqual(tally.failed, [], "no lookup failed")
  assert.deepStrictEqual(tally.differentDays, [], "Kliko shows exactly the days and streams Rd4 publishes, each under the stream Rd4 describes")
  assert.strictEqual(tally.elsewhere, 0, "no address resolves at another collector")
  assert.isAbove(tally.nextYear, 0, "random addresses here resolve with next year's pickups")
  assert.strictEqual(tally.thisYearOnly, 0, "no address has pickups this year but none next year")
  // An unmapped code is "check with your collector": a new one must be looked at, not passed quietly.
  assert.deepStrictEqual(Arr.difference(tally.unknownTypes, KNOWN_UNMAPPED), [], "every code Rd4 lists is mapped or known")
}

const served = Arr.flatMap(Registry.entries, (entry) => Arr.map(entry.served, (municipality) => ({ collector: entry.id, municipality })))

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: every served municipality", () => {
  it.live.each(served)("$collector: $municipality.name", ({ collector, municipality }) =>
    Effect.gen(function*() {
      const tally = yield* sample(collector, { code: municipality.code }, yield* samplesWanted)
      report({ code: municipality.code, ...tally })
      proven(tally)
    }).pipe(Effect.provide(stack)), timeoutFor(SAMPLES))
})

/** Beekdaelen's former municipalities, by their main town: Rd4 took over Schinnen from RWM in 2025. */
const FORMER = [
  { name: "Nuth", town: "Nuth" },
  { name: "Onderbanken", town: "Schinveld" },
  { name: "Schinnen", town: "Schinnen" }
]

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: Beekdaelen's former municipalities", () => {
  it.live.each(FORMER)("Beekdaelen, former $name ($town)", ({ name, town }) =>
    Effect.gen(function*() {
      const tally = yield* sample("rd4", { code: "1954", town }, yield* samplesWanted)
      report({ code: "1954", stratum: `former ${name}`, ...tally })
      proven(tally)
    }).pipe(Effect.provide(stack)), timeoutFor(SAMPLES))
})

/** Neighbours served by RWM (on Opzet): Rd4's API must not answer for them. */
const NEIGHBOURS = [{ code: "0888", name: "Beek" }, { code: "1883", name: "Sittard-Geleen" }]

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: neighbours never reach Rd4", () => {
  it.live.each(NEIGHBOURS)("$name is not Rd4's", ({ code }) =>
    Effect.gen(function*() {
      const [rd4] = Registry.entries
      const collector = toCollector(rd4, yield* Rd4)
      const outcomes = yield* Effect.forEach(Arr.makeBy(4, () => code), (c) =>
        randomAddress({ code: c }).pipe(
          Effect.flatMap(Effect.fromOption),
          Effect.retry({ times: 3 }),
          Effect.flatMap((s) => Effect.orDie(Address.toQuery(s.input))),
          Effect.flatMap(collector.findAddresses),
          // Reduced to a tag first: a surprise success would otherwise print the address.
          Effect.map(() => "found"),
          Effect.catch((error) =>
            Effect.succeed(typeof error === "object" && error !== null && "_tag" in error ? String(error._tag) : "error")),
          Effect.tap(() => Effect.sleep("2 seconds"))
        ))
      assert.notInclude(outcomes, "found")
    }).pipe(Effect.provide(Layer.merge(sdk, http))), 90_000)
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: Rd4's own answers", () => {
  const collector = Effect.map(Effect.service(Rd4), (api) => toCollector(Registry.entries[0], api))

  it.live("a house number that does not exist, and a unit that does not exist, are AddressNotFound", () =>
    Effect.gen(function*() {
      const sampled = yield* randomAddress({ code: "0917" }).pipe(Effect.flatMap(Effect.fromOption), Effect.retry({ times: 3 })) // Heerlen
      const c = yield* collector
      // No real address has the number 99999 or the addition ZZ9: Rd4 must not answer for either.
      const outcomes = yield* Effect.forEach([{ houseNumber: "99999" }, { houseNumber: sampled.input.houseNumber, addition: "ZZ9" }], (input) =>
        Effect.orDie(Address.toQuery({ postCode: sampled.input.postCode, ...input })).pipe(
          Effect.flatMap(c.findAddresses),
          Effect.map(() => "found"),
          Effect.catch((e) => Effect.succeed(e._tag))
        ))
      assert.deepStrictEqual(outcomes, ["AddressNotFound", "AddressNotFound"])
    }).pipe(Effect.provide(Layer.merge(sdk, http))), 30_000)

  it.live("a year Rd4 has not published is refused with its own message, not an error", () =>
    Effect.gen(function*() {
      const api = yield* Rd4
      const today = yield* PlainDate.today()
      // Find a home first, then ask three years ahead: no calendar is published that far.
      const sampled = yield* randomAddress({ code: "0917" }).pipe(
        Effect.flatMap(Effect.fromOption),
        Effect.flatMap((s) => Effect.orDie(Address.toQuery(s.input))),
        Effect.flatMap(api.findAddresses),
        Effect.retry({ times: 5 })
      )
      const year = PlainDate.toParts(today).year + 3
      const far = yield* api.calendar({
        addressId: sampled.id,
        from: PlainDate.PlainDate.make(`${year}-01-01`),
        to: PlainDate.PlainDate.make(`${year}-12-31`)
      })
      assert.deepStrictEqual(far, [])
    }).pipe(Effect.provide(Layer.merge(sdk, http))), 60_000)
})
