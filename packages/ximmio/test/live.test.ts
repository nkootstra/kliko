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
import { Address, Calendar, PlainDate, ResponseCache } from "@kliko/core"
import { Pdok } from "@kliko/pdok"
import { LiveOutcome, LiveSample, PublicationWatch } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import * as Layer from "effect/Layer"
import { collectors, Tenant, type TenantApi, toUnavailable, Ximmio } from "../src/index.ts"
import { judgeWithRecheck, judgementMessage } from "./judge.ts"
import { latchOf, leftOutByOracle, leftOutNote, oracleReadsLeftOut, sample, type SampleTally } from "./liveClassify.ts"
import { LEFT_OUT_RECHECKS, pendingRechecks, recheckDue } from "./rechecks.ts"

const http = FetchHttpClient.layer
const sdk = Ximmio.layer.pipe(Layer.provide(Pdok.layerRegister()), Layer.provide(http))
const stack = Calendar.layer(collectors).pipe(
  Layer.provide(ResponseCache.layerNone),
  Layer.provide(Pdok.layer().pipe(Layer.provide(http))),
  Layer.provideMerge(sdk),
  Layer.provideMerge(http)
)

/**
 * Dated types seen live and left unmapped on purpose: Ximmio gives no description to decide from.
 * Avalex's GREENBASKET is probably Delft's small city-centre GFT bin, but that is not proven, so it is
 * shown as "check with your collector". Anything new fails the check until it is mapped or added here.
 */
const KNOWN_UNMAPPED: ReadonlyArray<string> = ["GREENBASKET"]

/** `KLIKO_LIVE_SAMPLES` homes per municipality (6 nightly, 30 or more to admit): read here too, for the test's timeout. */
const SAMPLES = Number(process.env["KLIKO_LIVE_SAMPLES"] ?? "4")

/** The first sample's time limit, growing with the sample (`LiveSample.firstLimit`: 180 s for six homes); a recheck gets its own. */
const FIRST_LIMIT = LiveSample.firstLimit(SAMPLES)
const RECHECK_LIMIT = LiveSample.recheckLimit(5_000)

/** Every rule but next year's pickups (see `judge.ts`): these fail at once, on the first sample and on a recheck. */
export const strict = (tally: {
  readonly failed: ReadonlyArray<string>
  readonly differentDays: ReadonlyArray<string>
  readonly unknownTypes: ReadonlyArray<string>
  readonly leftOutWrong: number
}) => {
  assert.deepStrictEqual(tally.failed, [], "no lookup failed")
  assert.strictEqual(tally.leftOutWrong, 0, "Kliko names a bin left out of 2027 exactly where Ximmio's calendar leaves it out, only in Oudewater")
  assert.deepStrictEqual(tally.differentDays, [], "Kliko shows exactly the days the tenant publishes")
  assert.deepStrictEqual(Arr.difference(tally.unknownTypes, KNOWN_UNMAPPED), [], "every dated type is mapped or known")
}

/** The earliest and latest of the rounds' `lastPickup` ranges, as one range again. */
const spanOf = (days: ReadonlyArray<string>): Array<string> =>
  days.length > 0 ? [Arr.reduce(days, "9999", (a, b) => b < a ? b : a), Arr.reduce(days, "", (a, b) => b > a ? b : a)] : []


describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: every served municipality", () => {
  const cases = Arr.flatMap(Tenant.tenants, (tenant) => Arr.map(tenant.served, (m) => [tenant, m] as const))

  it.live.each(Arr.map(cases, ([tenant, municipality]) => ({ tenant, municipality })))("$tenant.id: $municipality.name", ({ tenant, municipality }) =>
    Effect.gen(function*() {
      const samples = yield* LiveSample.samplesWanted
      // Cut off, it writes the homes judged so far, marked incomplete, and fails (`LiveSample.firstSample`).
      const tally = yield* LiveSample.firstSample(
        samples,
        FIRST_LIMIT,
        (progress: (sofar: SampleTally) => void) => sample(tenant, municipality.code, samples, progress),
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

  it.live.each(Arr.map(cases, ([tenant, municipality]) => ({ tenant, municipality })))("$tenant.id: $municipality.name is never asked", ({ municipality }) =>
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

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: dated leftOut rechecks", () => {
  it.live.each(LEFT_OUT_RECHECKS)("$name: leftOut recheck after $after", ({ name, code, after, survey }) =>
    Effect.gen(function*() {
      const due = recheckDue(after, yield* PlainDate.today())
      PublicationWatch.remind({ watch: `${name} leftOut recheck after ${after}`, code, due })
      assert.isFalse(due, `due: ${survey} (see .github/live-check.md)`)
    }))
})

describe("the oracle's own reading of left-out bins (offline)", () => {
  const entry = (text: string, ...days: ReadonlyArray<string>) => ({ _pickupTypeText: text, pickupDates: days.map((d) => `${d}T00:00:00`) })

  it("finds a type left out only where 2027 has a household bin's day and none of the type or a bin that holds it", () => {
    assert.deepStrictEqual(leftOutByOracle([entry("PAPER", "2027-01-13")]), ["GREEN", "GREY", "PACKAGES"])
    assert.deepStrictEqual(leftOutByOracle([entry("PAPER", "2027-01-13"), entry("packagesbag ", "2027-01-06")]), ["GREEN", "GREY"])
    assert.deepStrictEqual(leftOutByOracle([entry("PAPER", "2027-01-13"), entry("BULKYRESTWASTE", "2027-01-06")]), ["GREEN"])
    assert.deepStrictEqual(leftOutByOracle([entry("GREY", "2026-12-31"), entry("PAPER", "2027-01-13")]), ["GREEN", "GREY", "PACKAGES"])
    assert.deepStrictEqual(leftOutByOracle([entry("GREY", "2026-12-31")]), [])
    assert.deepStrictEqual(leftOutByOracle([entry("TREE", "2027-01-09")]), [])
    assert.deepStrictEqual(leftOutByOracle([entry("PAPER", "2027-01-13"), entry("GREY", "2027-01-12"), entry("GREEN", "2027-01-05"), entry("PACKAGES", "2027-01-06")]), [])
  })

  it("reads a home by the municipality Kliko routed it to, never the one it was drawn in", () => {
    assert.isTrue(oracleReadsLeftOut("0589"))
    assert.isFalse(oracleReadsLeftOut("0632"))
  })

  it("fails a night where Kliko names other types than the oracle finds, in Oudewater or in Woerden", () => {
    assert.strictEqual(leftOutNote(["GREEN", "GREY"], ["GREEN", "GREY"]), "said")
    assert.isUndefined(leftOutNote([], []))
    assert.strictEqual(leftOutNote([], ["GREY"]), "wrong")
    assert.strictEqual(leftOutNote(["GREY"], []), "wrong")
    assert.strictEqual(leftOutNote(["GREY"], ["GREEN", "GREY"]), "wrong")
    const tally = { failed: [], differentDays: [], unknownTypes: [], leftOutWrong: 0 }
    strict(tally)
    assert.throws(() => strict({ ...tally, leftOutWrong: 1 }), /left out of 2027/)
  })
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

/**
 * What a tenant answers for 0000ZZ 1, which cannot exist (Dutch postcodes start at 1000), asked through its host's
 * latch (`latchOf`): the error's tag, or the collector's failure in the words the latch reads.
 */
const unknownAddress = (tenant: Tenant.Tenant) =>
  Effect.gen(function*() {
    const api: TenantApi = (yield* Ximmio).forTenant(tenant)
    const query = yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" }))
    return yield* latchOf(tenant).guard(
      Effect.flip(api.fetchAddress(query)).pipe(
        Effect.map((error): string => error._tag === "AddressNotFound" ? error._tag : LiveOutcome.failed(toUnavailable(tenant.name, error))),
        // Reduced to a fixed word first: a surprise success would otherwise print the address.
        Effect.catch(() => Effect.succeed("failed:an address was found"))
      )
    )
  })

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: the API's own answers", () => {
  it.live("answers an unknown address with an empty dataList", () =>
    Effect.gen(function*() {
      assert.strictEqual(yield* unknownAddress(Tenant.tenants[0]), "AddressNotFound")
    }).pipe(Effect.provide(sdk)), 30_000)

  it.live.each(Arr.filter(Tenant.tenants, (t) => t.refusesUnknown !== undefined))("$id: an unknown address is still not found, not an outage", (tenant) =>
    Effect.gen(function*() {
      assert.strictEqual(yield* unknownAddress(tenant), "AddressNotFound")
    }).pipe(Effect.provide(sdk)), 30_000)
})
