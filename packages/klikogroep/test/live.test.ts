/**
 * Contract test against the real portals: the proof behind the registry, and
 * the canary for upstream drift. Skipped unless `KLIKO_LIVE=1`.
 *
 * For every municipality in the registry, served or left out until its live
 * test admits it, it picks random addresses from PDOK at run time and asks the
 * full stack (PDOK locator, the Kliko Groep collectors) about them. A
 * municipality left out is asked through the same stack with its entry
 * promoted to served, so the test proves exactly what serving it would show;
 * it is compared with the oracle every night but judged for admission only
 * once it is served. Both are served as `unlisted` (the owner's decision of
 * 20 December 2026): a real address Kliko Groep does not know must be
 * `NotListed` (its 412 confirmed again 30 seconds later), a unit `NotListed`
 * with the unit reason, and a known address with no day one collection Kliko
 * cannot date (`no_days_published`), the oracle agreeing.
 *
 * Every sampled home's calendar is compared with Kliko Groep's own answer for
 * it, read by this file's own oracle: a request built from PDOK's address (not
 * Kliko's id), its own reading of the JSON, its own stream table and its own
 * reading of how far a calendar runs, sharing no code with the SDK (as
 * Straatbeeld's oracle is built). It reads the same route, so it proves Kliko
 * shows what Kliko Groep answers. There is no second public source to compare
 * with: the residents' portal's own
 * calendar file link (`MyKliko/wasteCalendarICS/…`) answered 412 for a home
 * the calendar route knew (December 2026), and the portal's own calendar
 * needs a login, which Kliko does not use.
 *
 * Units: the route takes one house-number segment, and how Kliko Groep reads
 * a letter or addition written into it is undocumented (December 2026: a
 * lettered number sometimes known where the bare number is not, a number with
 * its addition after a dash sometimes with other days). So Kliko never
 * answers a unit with a letter or addition (see `findAddresses`), and the
 * units stratum checks that every sampled unit is `NotListed` with the unit
 * reason, asking the portal nothing for it, and reports the share of units.
 *
 * An outage alarm (`outage.ts`): Kliko Groep's "unknown address" answer is the
 * same for a wrong client id, so a changed id would look like every home being
 * unknown. More than half of at least four plain addresses unknown fails the
 * run, in both municipalities.
 *
 * Addresses and responses are never written down or logged: only counts are,
 * and the codes of streams no rule covers.
 *
 * Kliko Groep publishes no rate limit; the test keeps to about one request a second.
 *
 *   KLIKO_LIVE=1 bun run test
 *   KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=30 bun run test          # more addresses per municipality
 *   KLIKO_LIVE=1 KLIKO_LIVE_REPORT=/tmp/kg.jsonl ...          # counts per municipality, one JSON line each
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Calendar, ResponseCache } from "@kliko/core"
import { Pdok } from "@kliko/pdok"
import { LiveOutcome, LiveSample } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import { KlikoGroep, Registry, toCollector } from "../src/index.ts"
import { failedOf, KNOWN_UNMAPPED, latchOf, oracleDays, oracleWord, sample } from "./liveClassify.ts"
import { outage } from "./outage.ts"

const http = FetchHttpClient.layer

/** PDOK addresses without a letter or addition. */
const PLAIN = "*:* -huisletter:[* TO *] -huisnummertoevoeging:[* TO *]"
const sdk = KlikoGroep.layer.pipe(Layer.provide(Pdok.layerRegister()), Layer.provide(http))

/** Every entry with its left-out municipalities served: what serving them would show. */
const candidates = Effect.map(Effect.service(KlikoGroep), (api) =>
  Arr.map(Registry.entries, (entry) =>
    toCollector({
      ...entry,
      served: [...entry.served, ...Arr.map(entry.excluded, (x) => x.municipality)],
      excluded: []
    }, api)))

/** The full stack: PDOK routes, the Kliko Groep collectors (left-out ones promoted) answer. */
const stack = Calendar.layer(candidates).pipe(
  Layer.provide(ResponseCache.layerNone),
  Layer.provide(Pdok.layer().pipe(Layer.provide(http))),
  Layer.provideMerge(sdk),
  Layer.provideMerge(http)
)


const timeoutFor = (samples: number) => 120_000 + samples * 40_000
const SAMPLES = Number(process.env["KLIKO_LIVE_SAMPLES"] ?? "4")

/** Counts only: one JSON line per municipality and stratum, for VERIFICATION.md and the nightly summary. */
const report = (line: Record<string, unknown>) => LiveSample.report({ entry: "klikogroep", ...line })

type Tally = Effect.Success<ReturnType<typeof sample>>

/** What every sample must show: nothing failed, Kliko Groep's days exactly, nothing Kliko Groep knows and Kliko misses. */
const faithful = (tally: Tally) => {
  assert.deepStrictEqual(tally.failed, [], "no lookup failed")
  assert.deepStrictEqual(tally.differentDays, [], "Kliko shows exactly the days and streams Kliko Groep lists")
  assert.strictEqual(tally.oracleFindsKlikoMisses, 0, "no plain address Kliko Groep has a calendar for is 'not found' in Kliko")
  assert.strictEqual(tally.elsewhere, 0, "no address resolves at another collector")
  assert.strictEqual(tally.missedFlipped, 0, "Kliko Groep's 'unknown' holds: no address it did not know was known 30 seconds later")
  assert.strictEqual(tally.notFoundReal, 0, "every real plain address is found or NotListed, never 'not found'")
  assert.strictEqual(tally.missedSuffix, 0, "every real unit is NotListed with the unit reason")
  // An unmapped stream is "check with your collector": a new one must be looked at, not passed quietly.
  assert.deepStrictEqual(Arr.difference(tally.unknownTypes, KNOWN_UNMAPPED), [], "every stream Kliko Groep dates is mapped or known")
}

/** The admission rules for a served municipality, beyond `faithful`: on the first sample and on a recheck alike. */
const admitted = (tally: Tally, unlisted: boolean) => {
  assert.strictEqual(tally.missedPlain, unlisted ? tally.missedPlain : 0, "every real plain address resolves, unless the municipality is unlisted")
  assert.strictEqual(tally.thisYearOnly, 0, "no address has pickups this year but none next year")
  // A known address with no day is "check with your collector" (no_days_published, the owner's decision of
  // 20 December 2026), counted apart; one with neither days nor that note is a failure.
  assert.strictEqual(tally.noSchedule, 0, "every resolved address has days, or no_days_published")
}

const listed = Arr.flatMap(Registry.entries, (entry) =>
  Arr.map([...entry.served, ...Arr.map(entry.excluded, (x) => x.municipality)], (municipality) => ({
    collector: entry.id,
    municipality,
    served: Arr.some(entry.served, (m) => m.code === municipality.code),
    unlisted: Arr.some(entry.unlisted, (u) => u.municipality.code === municipality.code)
  })))

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: every municipality in the registry", () => {
  it.live.each(listed)("$collector: $municipality.name", ({ collector, municipality, served, unlisted }) =>
    Effect.gen(function*() {
      const area = { code: municipality.code, filter: PLAIN }
      const samples = yield* LiveSample.samplesWanted
      const tally = yield* sample(collector, area, samples)
      report({ code: municipality.code, served, ...tally })
      faithful(tally)
      assert.isFalse(outage(tally), "outage: Kliko Groep does not know more than half of the sampled homes (a changed client id or an outage)")
      // Left out until admitted: compared, not judged for admission.
      if (!served) return
      admitted(tally, unlisted)
      // A few nightly homes can all lack days by luck (a quarter of Maassluis's homes have none): recheck at 30,
      // judged by every rule again.
      const judged = tally.nextYear === 0 && samples < 30 ? yield* sample(collector, area, 30) : tally
      if (judged !== tally) {
        report({ code: municipality.code, served, stratum: "recheck", ...judged })
        faithful(judged)
        assert.isFalse(outage(judged), "outage: Kliko Groep does not know more than half of the sampled homes (a changed client id or an outage)")
        admitted(judged, unlisted)
      }
      assert.isAbove(judged.nextYear, 0, "random addresses here resolve with next year's pickups")
    }).pipe(Effect.provide(stack)), timeoutFor(SAMPLES + 30))
})

/** Units with a letter or addition: never answered, NotListed with the unit reason. */
describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: units with a letter or addition", () => {
  it.live.each(listed)("$collector: $municipality.name, units", ({ collector, municipality }) =>
    Effect.gen(function*() {
      const area = { code: municipality.code, filter: "(huisletter:[* TO *] OR huisnummertoevoeging:[* TO *])" }
      const tally = yield* sample(collector, area, yield* LiveSample.samplesWanted)
      // How many residents a unit answer reaches: PDOK's counts of units and of all addresses, counts only.
      const units = yield* LiveSample.available(area)
      const addresses = yield* LiveSample.available({ code: municipality.code })
      report({ code: municipality.code, stratum: "units", units, addresses, ...tally })
      faithful(tally)
      assert.strictEqual(tally.unitRefused, tally.tried, "every unit with a letter or addition is NotListed with the unit reason")
    }).pipe(Effect.provide(stack)), timeoutFor(SAMPLES))
})

/** Neighbours each portal must not know: Doetinchem and Aalten for Oude IJsselstreek, Vlaardingen and Westland for Maassluis. */
const NEIGHBOURS = [
  { collector: "klikogroep-oude-ijsselstreek", code: "0222", name: "Doetinchem" },
  { collector: "klikogroep-oude-ijsselstreek", code: "0197", name: "Aalten" },
  { collector: "klikogroep-maassluis", code: "0622", name: "Vlaardingen" },
  { collector: "klikogroep-maassluis", code: "1783", name: "Westland" }
]

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: neighbours are never a portal's", () => {
  it.live.each(NEIGHBOURS)("$name is not $collector's", ({ collector, code }) =>
    Effect.gen(function*() {
      // Asked of the portal's host through its latch (`latchOf`): stopped, unasked, once that host has stopped.
      const latch = latchOf(collector)
      const outcomes = yield* Effect.forEach(Arr.makeBy(4, () => code), (c) =>
        LiveSample.someAddress({ code: c, filter: PLAIN }).pipe(
          // Reduced to a word first: a surprise calendar would otherwise print days.
          Effect.flatMap((s) => latch.guard(oracleWord(oracleDays(collector, s.input.postCode, String(s.input.houseNumber)), "none"))),
          // PDOK refusing a draw (403, 429) fails the test as itself: never counted as a neighbour's answer.
          Effect.catchIf((error) => !LiveSample.isRefused(error), (error) => Effect.succeed(`failed:${error._tag}`)),
          Effect.tap(() => latch.halted() ? Effect.void : Effect.sleep("2 seconds"))
        ))
      report({ code, stratum: "neighbour", collector, none: Arr.filter(outcomes, (o) => o === "none").length, tried: outcomes.length, failed: failedOf(outcomes) })
      assert.deepStrictEqual(outcomes, ["none", "none", "none", "none"])
    }).pipe(Effect.provide(http)), 90_000)
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: Kliko Groep's own answers", () => {
  it.live("a house number the register does not list is AddressNotFound, and the portal's 412 is its exact unknown answer", () =>
    Effect.gen(function*() {
      const entry = Option.getOrThrow(Arr.findFirst(Registry.entries, (e) => e.id === "klikogroep-oude-ijsselstreek"))
      const promoted = toCollector(entry, yield* KlikoGroep)
      const latch = latchOf(entry.id)
      const sampled = yield* LiveSample.someAddress({ code: "1509" })
      const kliko = yield* latch.guard(Effect.orDie(Address.toQuery({ postCode: sampled.input.postCode, houseNumber: "99999" })).pipe(
        Effect.flatMap(promoted.findAddresses),
        Effect.map(() => "found"),
        Effect.catch((e) => Effect.succeed(e._tag === "CollectorUnavailable" ? LiveOutcome.failed(e) : e._tag))
      ))
      // A lookup that failed, a refusal included, is reported as failed, so the nightly summary files it by its kind.
      report({ code: "1509", stratum: "own answers", failed: failedOf([kliko]) })
      assert.strictEqual(kliko, "AddressNotFound")
      const site = yield* latch.guard(oracleWord(oracleDays(entry.id, sampled.input.postCode, "99999"), "unknown"))
      report({ code: "1509", stratum: "own answers", failed: failedOf([site]) })
      assert.strictEqual(site, "unknown", "the portal's exact 412")
    }).pipe(Effect.provide(Layer.merge(sdk, http))), 30_000)
})
