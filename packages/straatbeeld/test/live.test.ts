/**
 * Contract test against the real endpoint: the proof behind the registry, and
 * the canary for upstream drift. Skipped unless `KLIKO_LIVE=1`.
 *
 * For every served municipality, and every one left out only until its next
 * year is published (Drimmelen, December 2026), it picks random addresses
 * from PDOK at run time and asks the full stack (PDOK locator, the Straatbeeld
 * collectors) about them. A municipality left out is asked through the same
 * stack with its entry promoted to served, so the test proves exactly what
 * serving it would show; it fails with "due" once next year is there.
 *
 * Every sampled home's calendar is compared with Straatbeeld's own answer for
 * it, read by this file's own oracle: a request built from PDOK's address
 * (not Kliko's id), its own reading of the JSON and its own stream table,
 * sharing no code with the SDK. There is no second public source to compare
 * with: Straatbeeld's calendar page and app call the same endpoint, and offer
 * no file to download.
 *
 * A unit with a letter or addition that PDOK lists gets its days only when
 * Straatbeeld gives it the same days as its bare number; otherwise Kliko
 * shows nothing (`unitUnclear`, see `operations/answers.ts`). For each unit
 * the oracle asks Straatbeeld with the letter (as a person types it in the
 * calendar page's form, which takes one letter; a unit with an addition only
 * is asked as the page can ask it, as its bare number), and as the bare
 * number. Where the two agree, Kliko must
 * show exactly those days (`unitSameAsBare`). Where they differ, Kliko must
 * show nothing and say why (`unitWithheld`). Kliko showing days for such a
 * unit (`unitDiffers`), or withholding one whose two answers agree, fails.
 * The oracle asks as Drimmelen's page posts (one letter, upper case, no
 * addition), not with the SDK's rule. At least one unit must show its days,
 * and at most one in ten may be withheld (`units.ts`).
 *
 * Addresses and responses are never written down or logged: only counts are,
 * and the names of streams no rule covers.
 *
 * Straatbeeld publishes no rate limit; the test keeps to about one request a second.
 *
 *   KLIKO_LIVE=1 bun run test
 *   KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=30 bun run test          # more addresses per municipality
 *   KLIKO_LIVE=1 KLIKO_LIVE_REPORT=/tmp/sb.jsonl ...          # counts per municipality, one JSON line each
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Calendar, PickupType, PlainDate, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import { Pdok } from "@kliko/pdok"
import { LiveSample, PublicationWatch } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { Registry, Straatbeeld, toCollector } from "../src/index.ts"
import * as Units from "./units.ts"
import * as Watches from "./watches.ts"

const http = FetchHttpClient.layer
const sdk = Straatbeeld.layer.pipe(Layer.provide(Pdok.layerRegister()), Layer.provide(http))

/** Keep the January cutoff for the admission runs with Drimmelen served locally. */
const PENDING: ReadonlyArray<string> = ["1719"]

/** Every entry with its pending municipalities served: what serving them would show. */
const candidates = Effect.map(Effect.service(Straatbeeld), (api) =>
  Arr.map(Registry.entries, (entry) => {
    const pending = Arr.filter(entry.excluded, (x) => Arr.contains(PENDING, x.municipality.code))
    return toCollector({
      ...entry,
      served: [...entry.served, ...Arr.map(pending, (x) => x.municipality)],
      excluded: Arr.filter(entry.excluded, (x) => !Arr.contains(PENDING, x.municipality.code))
    }, api)
  }))

/** The full stack: PDOK routes, the Straatbeeld collectors (pending ones promoted) answer. */
const stack = Calendar.layer(candidates).pipe(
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
  | "runOut" // resolved; Kliko says "not published yet" and Straatbeeld lists no day from today either
  | "elsewhere" // resolved at another collector
  | "missed" // not found; Straatbeeld has no calendar for its postcode either
  | "unitDiffers" // a unit Straatbeeld answers differently from its bare number, and Kliko showed days for it
  | "unitWithheld" // a unit Straatbeeld answers differently from its bare number, and Kliko showed nothing (unitUnclear)
  | "oracleFindsKlikoMisses" // a plain address Kliko does not find, but Straatbeeld has a calendar for
  | `failed:${string}` // anything else, by error tag, twice in a row
  | `flaky:${string}` // failed once, then answered: reported, not failing

/**
 * Stream names no rule maps, seen and accepted as "check with your collector": `kerstboom`, one January day in the
 * 2027 calendar. No Drimmelen page read so far says the trees are collected at the door.
 */
const KNOWN_UNMAPPED: ReadonlyArray<string> = ["kerstboom"]

/** Straatbeeld's stream names as Kliko names them: the oracle's own table, not the SDK's. */
const ORACLE_KEYS: Record<string, string> = { rest: "GREY", gft: "GREEN", pbd: "PACKAGES", papier: "PAPER" }

const USER_AGENT = "kliko-straatbeeld-live-test (+https://github.com/nkootstra/kliko)"

/** The oracle could not read Straatbeeld: says what, never the response. */
class OracleError extends Schema.TaggedError<OracleError>()("OracleError", { what: Schema.String }) {}

const OracleBody = Schema.Struct({
  collections: Schema.Unknown
})

const hostFor = (collectorId: string) => Option.match(Arr.findFirst(Registry.entries, (e) => e.id === collectorId), { onNone: () => "", onSome: (e) => e.host })

/**
 * The oracle: Straatbeeld's answer for an address, as `date|stream` from today, or `null` when it
 * answers 422 (no calendar). Built from PDOK's address; `suffix` goes in `house_letter` (see `suffixOf`).
 */
const oracleDays = (collectorId: string, input: { readonly postCode: string; readonly houseNumber: number; readonly suffix: string }, today: string) =>
  Effect.gen(function*() {
    const client = (yield* HttpClient.HttpClient).pipe(
      HttpClient.transformResponse(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }))
    )
    const request = HttpClientRequest.post(`${hostFor(collectorId)}/v1/waste-calendar`).pipe(
      HttpClientRequest.setHeaders({ "User-Agent": USER_AGENT, Accept: "application/json", "Content-Type": "application/json" }),
      HttpClientRequest.bodyText(JSON.stringify({
        postal_code: input.postCode.replace(/\s/g, "").toUpperCase(),
        house_number: String(input.houseNumber),
        house_letter: input.suffix === "" ? null : input.suffix
      }), "application/json")
    )
    const response = yield* client.execute(request)
    if (response.status === 422) return null
    if (response.status !== 200) return yield* new OracleError({ what: `HTTP ${response.status}` })
    const body = yield* Schema.decodeUnknownEffect(OracleBody)(yield* response.json).pipe(
      Effect.mapError(() => new OracleError({ what: "no collections" }))
    )
    const collections = body.collections
    if (Array.isArray(collections)) return collections.length === 0 ? [] : yield* new OracleError({ what: "collections is a non-empty list" })
    if (typeof collections !== "object" || collections === null) return yield* new OracleError({ what: "collections is not an object" })
    const days: Array<string> = []
    for (const months of Object.values(collections)) {
      for (const list of Object.values(months as Record<string, ReadonlyArray<{ readonly date: { readonly formatted: string }; readonly data: ReadonlyArray<{ readonly name: string }> }>>)) {
        for (const entry of list) {
          for (const stream of entry.data) days.push(`${entry.date.formatted}|${ORACLE_KEYS[stream.name] ?? stream.name}`)
        }
      }
    }
    return Arr.dedupe(Arr.filter(days, (d) => d.slice(0, 10) >= today))
  }).pipe(Effect.catchTags({
    HttpClientError: (e) => Effect.fail(new OracleError({ what: `request ${e.reason._tag}` }))
  }))

interface Tallies {
  readonly seen: Array<string>
  readonly fidelity: Array<string>
  readonly lastDays: Array<string>
  /** Units whose answer equals their bare number's. */
  readonly units: Array<"same">
  /** Units with an addition and no letter that Kliko withheld: the page cannot ask them, so the oracle cannot judge. */
  readonly additionOnly: Array<"withheld">
  /** Evidence only: units with a letter and an addition, whether letter and addition together get the letter's days. */
  readonly combined: Array<"same" | "differs">
  /** For each home: the kerbside types that stop while another goes on (`CoreTesting.stoppedTypes`). */
  readonly stopped: Array<ReadonlyArray<string>>
}

/** What Drimmelen's calendar page posts for the unit (`Units.pageLetter`): its letter in upper case; never an addition. Not the SDK's rule. */
const suffixOf = (input: LiveSample.Sampled["input"]) => Units.pageLetter(input.houseLetter)

/** Kliko's own fixed reason for a unit whose two calendars differ (`Client.toUnavailable`). */
const isUnitUnclear = (error: { readonly _tag: string }) => error._tag === "CollectorUnavailable" && "reason" in error && error.reason === "unitUnclear"

type Raw = { readonly postCode: string; readonly houseNumber: number }

/**
 * Evidence only, counted and never asserted: for a unit with a letter and an addition, whether Straatbeeld gives the
 * two together (`A2`, as the 24 December 2026 sample sent them) the same days as the letter alone (what Kliko sends).
 */
const letterAndAddition = (collectorId: string, raw: Raw, input: LiveSample.Sampled["input"], letterDays: ReadonlyArray<string> | null, today: string, tallies: Tallies) =>
  input.houseLetter === "" || input.addition === ""
    ? Effect.void
    : Effect.gen(function*() {
      yield* Effect.sleep("1 second")
      const both = yield* oracleDays(collectorId, { ...raw, suffix: `${input.houseLetter}${input.addition}`.toUpperCase() }, today)
      tallies.combined.push(JSON.stringify(both) === JSON.stringify(letterDays) ? "same" : "differs")
    })

/**
 * For a unit Kliko withheld: the page's answer for the unit and the bare number's must differ, or Kliko withheld one
 * it could have shown. A unit with an addition and no letter cannot be asked on the page (it has no addition field),
 * so the oracle cannot judge it: it is counted as withheld (`withheldAdditionOnly` too), within the same bound.
 */
const withheld = (collectorId: string, raw: Raw, input: LiveSample.Sampled["input"], today: string, tallies: Tallies) =>
  Effect.gen(function*() {
    if (suffixOf(input) === "") {
      tallies.additionOnly.push("withheld")
      return "unitWithheld" satisfies Outcome
    }
    const site = yield* oracleDays(collectorId, { ...raw, suffix: suffixOf(input) }, today)
    yield* letterAndAddition(collectorId, raw, input, site, today, tallies)
    yield* Effect.sleep("1 second")
    const bare = yield* oracleDays(collectorId, { ...raw, suffix: "" }, today)
    return (JSON.stringify(bare) !== JSON.stringify(site)
      ? "unitWithheld"
      : "failed:oracle Kliko withheld a unit Straatbeeld answers as its bare number") satisfies Outcome
  })

const classify = (collectorId: string, sampled: LiveSample.Sampled, tallies: Tallies) =>
  Effect.gen(function*() {
    const calendar = yield* Calendar.Calendar
    const today = yield* PlainDate.today()
    const raw = { postCode: sampled.input.postCode, houseNumber: sampled.input.houseNumber }
    const resolved = yield* Effect.result(calendar.resolve(sampled.input))
    if (resolved._tag === "Failure") {
      const error = resolved.failure
      if (sampled.hasSuffix && isUnitUnclear(error)) return yield* withheld(collectorId, raw, sampled.input, today, tallies)
      if (error._tag !== "AddressNotFound" && error._tag !== "AmbiguousAddress") return yield* Effect.fail(error)
      const site = yield* oracleDays(collectorId, { ...raw, suffix: suffixOf(sampled.input) }, today)
      return (site === null ? "missed" : "oracleFindsKlikoMisses") satisfies Outcome
    }
    const at = resolved.success
    if (at.collector.id !== collectorId) return "elsewhere" satisfies Outcome
    const to = PlainDate.addDays(today, 400)
    const listed = yield* Effect.result(calendar.pickups(at, { from: today, to }))
    if (listed._tag === "Failure") {
      const error = listed.failure
      if (sampled.hasSuffix && isUnitUnclear(error)) return yield* withheld(collectorId, raw, sampled.input, today, tallies)
      // Our own fixed wording (Client.toUnavailable): the year Straatbeeld published has run out.
      if (error._tag !== "CollectorUnavailable" || !error.detail.endsWith(Watches.NOT_PUBLISHED)) return yield* Effect.fail(error)
      return Watches.ranOut(yield* oracleDays(collectorId, { ...raw, suffix: suffixOf(sampled.input) }, today)) satisfies Outcome
    }
    const pickups = listed.success
    const shown = Arr.dedupe(Arr.map(pickups, (p) => `${p.date}|${PickupType.key(p.type)}`))
    const site = yield* oracleDays(collectorId, { ...raw, suffix: suffixOf(sampled.input) }, today)
    if (site === null) return yield* new OracleError({ what: "Straatbeeld has no calendar for an address Kliko found" })
    if (sampled.hasSuffix) {
      // Kliko shows a unit's days only when Straatbeeld answers it exactly as its bare number.
      yield* letterAndAddition(collectorId, raw, sampled.input, site, today, tallies)
      yield* Effect.sleep("1 second")
      const bare = yield* oracleDays(collectorId, { ...raw, suffix: "" }, today)
      if (JSON.stringify(bare) !== JSON.stringify(site)) return "unitDiffers" satisfies Outcome
      tallies.units.push("same")
    }
    tallies.fidelity.push(CoreTesting.compareDays(Arr.filter(site, (d) => d.slice(0, 10) <= to), shown))
    tallies.seen.push(...Arr.map(Arr.filter(pickups, (p) => PickupType.PickupType.guards.Unknown(p.type)), (p) => PickupType.key(p.type)))
    const regular = Arr.filter(pickups, (p) => !PickupType.PickupType.guards.Unknown(p.type))
    if (regular.length === 0) return "noSchedule" satisfies Outcome
    tallies.lastDays.push(regular[regular.length - 1]?.date ?? "")
    const reach = CoreTesting.reach(today, CoreTesting.windowAt(calendar.collectors, at))
    tallies.stopped.push(CoreTesting.stoppedTypes(regular, today, CoreTesting.windowAt(calendar.collectors, at)))
    const threshold = Arr.contains(PENDING, at.municipality.code) ? Watches.drimmelenReach(reach) : reach
    return (Arr.some(regular, (p) => p.date > threshold) ? "nextYear" : "thisYearOnly") satisfies Outcome
  }).pipe(
    Effect.catch((error): Effect.Effect<Outcome> =>
      Effect.succeed(
        // Our own fixed wording, never response content: safe to count.
        error._tag === "CollectorUnavailable"
          ? `failed:${error.detail}` satisfies Outcome
          : error._tag === "OracleError"
          ? `failed:oracle ${error.what}` satisfies Outcome
          : `failed:${error._tag}` satisfies Outcome
      ))
  )

const count = (outcomes: ReadonlyArray<Outcome>, outcome: Outcome) => Arr.filter(outcomes, (o) => o === outcome).length

/**
 * Requests to Straatbeeld per address: Kliko's lookup (one for a bare number, two for a unit; its calendar reads the
 * kept answers), then the oracle's (one, or two for a unit, three with a letter and an addition, a second apart).
 * At most five, about one a second.
 */
const PACE = "3 seconds"

/** Asks about `samples` random addresses in an area, one at a time; returns counts only. */
const sample = (collectorId: string, area: LiveSample.Area, samples: number) =>
  Effect.gen(function*() {
    const tallies: Tallies = { seen: [], fidelity: [], lastDays: [], units: [], combined: [], additionOnly: [], stopped: [] }
    const sampled = yield* LiveSample.randomAddresses(area, samples)
    const outcomes = yield* Effect.forEach(sampled, (s) =>
      CoreTesting.retryFailedOnce(classify(collectorId, s, tallies)).pipe(Effect.tap(() => Effect.sleep(PACE))))
    const lastDays = Arr.sort(Arr.filter(tallies.lastDays, (d) => d !== ""), (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0))
    return {
      tried: outcomes.length,
      withSuffix: Arr.filter(sampled, (x) => x.hasSuffix).length,
      nextYear: count(outcomes, "nextYear"),
      thisYearOnly: count(outcomes, "thisYearOnly"),
      stoppedTypes: CoreTesting.countStopped(tallies.stopped),
      noSchedule: count(outcomes, "noSchedule"),
      runOut: count(outcomes, "runOut"),
      elsewhere: count(outcomes, "elsewhere"),
      missed: count(outcomes, "missed"),
      unitSameAsBare: tallies.units.length,
      unitDiffers: count(outcomes, "unitDiffers"),
      unitWithheld: count(outcomes, "unitWithheld"),
      withheldAdditionOnly: tallies.additionOnly.length,
      letterAdditionSame: Arr.filter(tallies.combined, (c) => c === "same").length,
      letterAdditionDiffers: Arr.filter(tallies.combined, (c) => c === "differs").length,
      oracleFindsKlikoMisses: count(outcomes, "oracleFindsKlikoMisses"),
      failed: Arr.filter(outcomes, (o) => o.startsWith("failed:")),
      flaky: Arr.filter(outcomes, (o) => o.startsWith("flaky:")),
      unknownTypes: Arr.dedupe(tallies.seen),
      lastDayRange: lastDays.length === 0 ? [] : [lastDays[0], lastDays[lastDays.length - 1]],
      sameDaysAsStraatbeeld: Arr.filter(tallies.fidelity, (f) => f === "same").length,
      differentDays: Arr.filter(tallies.fidelity, (f) => f !== "same")
    }
  })

const timeoutFor = (samples: number) => 120_000 + samples * 30_000
const SAMPLES = Number(process.env["KLIKO_LIVE_SAMPLES"] ?? "4")

/** Counts only: one JSON line per municipality and stratum, for VERIFICATION.md and the nightly summary. */
const report = (line: Record<string, unknown>) => LiveSample.report({ entry: "straatbeeld", ...line })

type Tally = Effect.Success<ReturnType<typeof sample>>

/** What every sample must show: nothing failed, Straatbeeld's days exactly, nothing Straatbeeld knows and Kliko misses. */
const faithful = (tally: Tally) => {
  assert.deepStrictEqual(tally.failed, [], "no lookup failed")
  assert.deepStrictEqual(tally.differentDays, [], "Kliko shows exactly the days and streams Straatbeeld lists")
  assert.strictEqual(tally.oracleFindsKlikoMisses, 0, "no plain address Straatbeeld has a calendar for is 'not found' in Kliko")
  assert.strictEqual(tally.elsewhere, 0, "no address resolves at another collector")
  assert.strictEqual(tally.unitDiffers, 0, "Kliko shows no days for a unit Straatbeeld answers differently from its bare number")
  // An unmapped stream is "check with your collector": a new one must be looked at, not passed quietly.
  assert.deepStrictEqual(Arr.difference(tally.unknownTypes, KNOWN_UNMAPPED), [], "every stream Straatbeeld dates is mapped or known")
}

const listed = Arr.flatMap(Registry.entries, (entry) => [
  ...Arr.map(entry.served, (municipality) => ({ collector: entry.id, municipality, pending: false })),
  ...Arr.map(Arr.filter(entry.excluded, (x) => Arr.contains(PENDING, x.municipality.code)), (x) => ({
    collector: entry.id,
    municipality: x.municipality,
    pending: true
  }))
])

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: every served or pending municipality", () => {
  it.live.each(listed)("$collector: $municipality.name", ({ collector, municipality, pending }) =>
    Effect.gen(function*() {
      const tally = yield* sample(collector, { code: municipality.code }, yield* LiveSample.samplesWanted)
      report({ code: municipality.code, pending, ...tally })
      if (pending) {
        // The watch judges this same sample: "not yet" only when a home had a calendar to judge and no lookup failed.
        const counts = Watches.drimmelen(tally)
        const verdict = PublicationWatch.verdict(counts)
        PublicationWatch.report({ watch: `${municipality.name} 2027`, code: municipality.code, counts, verdict })
        assert.strictEqual(
          verdict,
          "notYet",
          PublicationWatch.message(verdict, counts, `${municipality.name} now lists pickups after January 2027 in Straatbeeld. Prove it at 30 samples and serve it (see .github/live-check.md)`)
        )
      }
      faithful(tally)
      if (!pending) {
        assert.strictEqual(tally.thisYearOnly, 0, "no address has pickups this year but none next year")
        assert.strictEqual(tally.runOut, 0, "no address has run out of published days")
        assert.strictEqual(tally.noSchedule, 0, "every resolved address has a bin at the door")
        assert.isAbove(tally.nextYear, 0, "random addresses here resolve with next year's pickups")
      }
    }).pipe(Effect.provide(stack)), timeoutFor(SAMPLES))
})

/** Units with a letter or addition: their bare number's days where Straatbeeld agrees, nothing where it does not. */
describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: units with a letter or addition", () => {
  it.live.each(listed)("$collector: $municipality.name, units", ({ collector, municipality }) =>
    Effect.gen(function*() {
      const area = { code: municipality.code, filter: "(huisletter:[* TO *] OR huisnummertoevoeging:[* TO *])" }
      const tally = yield* sample(collector, area, yield* LiveSample.samplesWanted)
      report({ code: municipality.code, stratum: "units", ...tally })
      faithful(tally)
      // At least one unit shows its bare number's days, and few are withheld (`units.ts`).
      assert.deepStrictEqual(Units.unitProblems(tally), [], "units: some show their bare number's days, at most one in ten withheld")
      assert.strictEqual(
        tally.unitSameAsBare + tally.unitWithheld + tally.runOut + tally.missed,
        tally.tried,
        "every unit shows its bare number's days, shows nothing where Straatbeeld answers it otherwise, or its postcode has no calendar"
      )
    }).pipe(Effect.provide(stack)), timeoutFor(SAMPLES))
})

/** Neighbours Straatbeeld does not hold a calendar for: Geertruidenberg (Opzet), Oosterhout, Breda, Moerdijk. */
const NEIGHBOURS = [{ code: "0779", name: "Geertruidenberg" }, { code: "0826", name: "Oosterhout" }, { code: "0758", name: "Breda" }, {
  code: "1709",
  name: "Moerdijk"
}]

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: neighbours never reach Drimmelen's Straatbeeld", () => {
  it.live.each(NEIGHBOURS)("$name is not Drimmelen's", ({ code }) =>
    Effect.gen(function*() {
      const outcomes = yield* Effect.forEach(Arr.makeBy(4, () => code), (c) =>
        LiveSample.someAddress({ code: c }).pipe(
          Effect.flatMap((s) => oracleDays("drimmelen", { postCode: s.input.postCode, houseNumber: s.input.houseNumber, suffix: "" }, "0000-00-00")),
          // Reduced to a word first: a surprise calendar would otherwise print days.
          Effect.map((days) => (days === null ? "none" : "calendar")),
          // PDOK refusing a draw (403, 429) fails the test as itself: never counted as a neighbour's answer.
          Effect.catchIf((error) => !LiveSample.isRefused(error), (error) => Effect.succeed(`failed:${error._tag}`)),
          Effect.tap(() => Effect.sleep("2 seconds"))
        ))
      report({ code, stratum: "neighbour", none: Arr.filter(outcomes, (o) => o === "none").length, tried: outcomes.length })
      assert.deepStrictEqual(outcomes, ["none", "none", "none", "none"])
    }).pipe(Effect.provide(http)), 90_000)
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: Straatbeeld's own answers", () => {
  it.live("a house number and a unit the register does not list are AddressNotFound, though Straatbeeld answers for any number and letter", () =>
    Effect.gen(function*() {
      const [entry] = Registry.entries
      const promoted = toCollector({ ...entry, served: [...entry.served, ...Arr.map(entry.excluded, (x) => x.municipality)], excluded: [] }, yield* Straatbeeld)
      const sampled = yield* LiveSample.someAddress({ code: "1719" })
      const outcomes = yield* Effect.forEach([{ houseNumber: "99999" }, { houseNumber: sampled.input.houseNumber, addition: "ZZ9" }], (input) =>
        Effect.orDie(Address.toQuery({ postCode: sampled.input.postCode, ...input })).pipe(
          Effect.flatMap(promoted.findAddresses),
          Effect.map(() => "found"),
          Effect.catch((e) => Effect.succeed(e._tag)),
          Effect.tap(() => Effect.sleep("1 second"))
        ))
      assert.deepStrictEqual(outcomes, ["AddressNotFound", "AddressNotFound"])
    }).pipe(Effect.provide(Layer.merge(sdk, http))), 30_000)

  it.live("each deployment's host is that municipality's", () =>
    Effect.gen(function*() {
      const client = yield* HttpClient.HttpClient
      for (const entry of Registry.entries) {
        const response = yield* client.execute(HttpClientRequest.get(`${entry.host}/v1/public/default-organisation`).pipe(
          HttpClientRequest.setHeaders({ "User-Agent": USER_AGENT, Accept: "application/json" })
        ))
        const body = yield* Schema.decodeUnknownEffect(Schema.Struct({ data: Schema.Struct({ center_municipality: Schema.String }) }))(yield* response.json)
        const names = [...Arr.map(entry.served, (m) => m.name), ...Arr.map(entry.excluded, (x) => x.municipality.name)]
        assert.include(names, body.data.center_municipality, entry.id)
      }
    }).pipe(Effect.provide(http)), 30_000)
})
