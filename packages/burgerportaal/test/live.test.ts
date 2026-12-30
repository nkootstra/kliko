/**
 * Contract test against the real API: the proof behind the registry, and the
 * canary for upstream drift. Skipped unless `KLIKO_LIVE=1`; needs
 * `BURGERPORTAAL_API_KEY`.
 *
 * Generic over the registry: for every municipality an entry serves or starts
 * in, it picks random addresses from PDOK at run time, and more among units
 * with a house letter, an addition, and both, and asks the full stack (PDOK
 * locator, the BurgerPortaal collectors) about them. Every sampled home's
 * calendar is compared with what 21south's own public portal shows for it
 * (`./oracle.ts`, sharing no code with the SDK), from the collector's first
 * day there. A unit Kliko cannot find is checked on the portal too: the portal
 * must not find it either. A unit only the data API lists (the portal lists
 * no unit to choose) is counted as `apiOnly`, at most 1 in 30 of each
 * collector's homes per night, summed over its tests, the
 * owner's acceptance of 17 December 2026 (`./apiOnly.ts`). An organisation whose residents get one printed calendar
 * for the whole municipality instead (Nijkerk) is compared with that calendar (`./weekPattern.ts`, the owner's decision
 * of 17 December 2026): every home found, on one weekday, with exactly the printed days. An admission adds its organisation's row to
 * `ORACLE_LABELS` (the portal's stream names, the oracle's own table) and to
 * `NEIGHBOURS` (required: at least one municipality it does not collect for,
 * whose addresses must be not found or placed elsewhere); nothing else here.
 *
 * Each completed sample reports operation counts and total milliseconds in `timing`. The draw excludes
 * the unit stratum size check. Resolution includes PDOK, pickups include the second unit lookup, and the
 * portal includes its own pacing. Attempts include retries. The outer three-second pauses are separate.
 *
 * Addresses, ids, tokens, session cookies and responses are never written
 * down or logged: only counts are, and the names of streams no rule covers.
 *
 * One anonymous account serves the whole run (the layer is built once). The
 * portal and the API are paced: 3 seconds after each address or lookup (`PACE`).
 *
 *   KLIKO_LIVE=1 BURGERPORTAAL_API_KEY=… bunx vitest run packages/burgerportaal/test/live.test.ts
 *   KLIKO_LIVE_SAMPLES=30 …                       # homes per municipality (units: a third of that per stratum)
 *   KLIKO_LIVE_REPORT=/tmp/burgerportaal.jsonl …  # counts per municipality, one JSON line each
 */
import { assert, describe, it, layer } from "@effect/vitest"
import { Address, Calendar, PickupType, PlainDate, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import { Pdok } from "@kliko/pdok"
import { LiveOutcome, LiveSample, PublicationWatch } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import * as Layer from "effect/Layer"
import { Burgerportaal, collectorsOf, Registry, toCollector } from "../src/index.ts"
import { missingNeighbours, type Neighbour, neighbourVerdict } from "./neighbours.ts"
import { OracleError, portalDays, slugOf } from "./oracle.ts"
import { API_ONLY_RATE, countsAsApiOnly, isApiOnly, judgedHomes, type KlikoAnswer, nightWithinBound, perCollector, type Run } from "./apiOnly.ts"
import { bareVerdict } from "./bare.ts"
import { knownUnmapped, oracleLabel } from "./labels.ts"
import { type BinYears, binYears, countBinYears, decemberWithoutNextYear, TREE_ONLY_WATCH } from "./treeOnly.ts"
import { pairUnknown } from "./pairing.ts"
import { startReminders } from "./starts.ts"
import { sampleTiming } from "./sampleTiming.ts"
import { reportIfStopped, sampleLimit, timeoutFor } from "./stopped.ts"
import { askEach, diagnosticRefusal, makeLatch, makeRequests } from "./refusal.ts"
import * as Rows from "./rows.ts"
import { cellVerdict, EMPTY_ACCEPTED, emptyAllowed, isUnproven, nightAllowed, RANDOM, unitSamples } from "./emptyShare.ts"
import { endedPattern, homeWeekday, judge, WEEK_PATTERNS, type WeekPattern } from "./weekPattern.ts"
import { layerConfig as configLayer } from "../src/Config.ts"

const LIVE = process.env["KLIKO_LIVE"] === "1"

/**
 * The pause after each address, neighbour or diagnostic lookup: 3 seconds, the floor under 21south's conditions since
 * a faster diagnostic pass met a 429 on 17 December 2026 (see VERIFICATION.md, "How the data API writes a unit").
 */
const PACE = "3 seconds"

const http = FetchHttpClient.layer

/** The requests the SDK sends to 21south, counted for the latch; PDOK's and the portal's are not (see `refusal.ts`). */
const requests = makeRequests()
const sdk = Burgerportaal.layer.pipe(Layer.provide(requests.layer(http)))

/**
 * Set by 21south's first HTTP 403 or 429 in this run, or by three lookups in a row that could not reach it: nothing
 * after it is asked (see `refusal.ts`).
 */
const latch = makeLatch(requests.count)

/**
 * The full stack, built once for the whole file: PDOK routes, the BurgerPortaal collectors answer. It is the
 * registry as admitted (`collectorsOf`), the collectors Kliko serves.
 */
const stack = Calendar.layer(collectorsOf(Registry.entries)).pipe(
  Layer.provide(ResponseCache.layerNone),
  Layer.provide(Pdok.layer().pipe(Layer.provide(http))),
  Layer.provideMerge(sdk),
  Layer.provideMerge(http)
)

/** What happened to one address, as a tag: errors are reduced to their tag, so a failure never prints the address. */
type Outcome =
  | "nextYear" // resolved at the expected collector; regular pickups after January next year
  | "thisYearOnly" // resolved; regular pickups, but none next calendar year
  | "seasonalOnly" // resolved; only Christmas-tree days, the same as the portal's
  | "emptyOnBoth" // resolved; no days at all, and none on the portal either (answered "unavailable" until proven)
  | "emptyInKlikoOnly" // resolved; no days in Kliko, but the portal lists some
  | "emptyUnreadable" // resolved; no days at all, against a printed calendar (answered "unavailable"; bounded per stratum)
  | "elsewhere" // resolved at another collector
  | "missedPlain" // not found, no letter or addition; the portal does not find it either
  | "missedSuffix" // not found, with a letter or addition; the portal does not find it either
  | "portalFindsKlikoMisses" // not found by Kliko, but the portal shows a calendar for it
  | "apiOnly" // found and answered by Kliko; the portal lists no unit to choose (accepted by the owner, at most 1 in 30)
  | `failed:${string}` // anything else, by error tag or fixed wording, twice in a row

interface Tallies {
  readonly timing: ReturnType<typeof sampleTiming>
  readonly seen: Array<string>
  readonly fidelity: Array<string>
  /** For a home without next year's calendar: its streams and the month of its last day, nothing more. */
  readonly ending: Array<string>
  /** For each home the oracle found through the bare number's unit list: whether Kliko agreed with the portal. */
  readonly unitList: Array<boolean>
  /** For each unmapped code: the portal's streams on its days, with counts ("RESTHB≈Restafval (52/52 days)"). */
  readonly pairs: Array<string>
  /** For each `apiOnly` home: what Kliko tells it against the portal's days for the bare number (fixed words and counts). */
  readonly apiOnly: Array<string>
  /** For each home compared with a printed calendar: "same" or "differs", and its weekday ("same Fri"). */
  readonly weekdays: Array<string>
  /** For each home: the kerbside types that stop while another goes on (`CoreTesting.stoppedTypes`). */
  readonly stopped: Array<ReadonlyArray<string>>
  /** For each `portalFindsKlikoMisses` home: Kliko's error, whether it is a unit, and how the portal found it (fixed words). */
  readonly misses: Array<string>
  /** For each home with bin days: the years they fall in (`treeOnly.ts`). */
  readonly binYears: Array<BinYears>
}

/** Units the portal shows and Kliko calls "not found", held in memory for the rows diagnostic below, never written. */
const missedUnits: Array<{ readonly collector: string; readonly unit: Rows.Unit }> = []

const classify = (target: Target, sampled: LiveSample.Sampled, tallies: Tallies) =>
  Effect.gen(function*() {
    const { collector: collectorId, slug } = target
    const calendar = yield* Calendar.Calendar
    const today = yield* PlainDate.today()
    // Compared from the collector's first day there, when it starts later.
    const from = target.firstDay !== undefined && target.firstDay > today ? PlainDate.PlainDate.make(target.firstDay) : today
    const oracle = (input: LiveSample.Sampled["input"]) =>
      Effect.map(tallies.timing.measure("portal", portalDays(slug, input, from)), (c) => ({
        known: c.known,
        unknownBecause: c.unknownBecause,
        viaUnitList: c.viaUnitList,
        raw: c.days,
        bareNumber: c.bareNumberDays?.map((d) => `${d.date}|${oracleLabel(collectorId, d.label, d.date)}`),
        days: c.days.map((d) => `${d.date}|${oracleLabel(collectorId, d.label, d.date)}`)
      }))
    const unitList = (portal: { readonly viaUnitList: boolean }, agreed: boolean) => {
      if (portal.viaUnitList) tallies.unitList.push(agreed)
    }
    const resolved = yield* Effect.result(tallies.timing.measure("resolve", calendar.resolve(sampled.input)))
    if (resolved._tag === "Failure") {
      const error = resolved.failure
      if (error._tag !== "AddressNotFound" && error._tag !== "AmbiguousAddress") return yield* Effect.fail(error)
      // Kliko says "not found": the portal must not show a calendar either.
      const portal = yield* oracle(sampled.input)
      if (portal.known) {
        // Whether Kliko knows the bare number there: tells "BurgerPortaal lists other units" from "it lists none".
        const bare = sampled.hasSuffix
          ? yield* Effect.result(tallies.timing.measure("resolve", calendar.resolve({ ...sampled.input, houseLetter: "", addition: "" }))).pipe(
            Effect.map((r) => r._tag === "Success" ? "Kliko finds the bare number" : `the bare number is ${r.failure._tag} too`)
          )
          : "plain"
        if (sampled.hasSuffix) missedUnits.push({ collector: collectorId, unit: sampled.input })
        tallies.misses.push(
          `${error._tag}, ${sampled.hasSuffix ? "a unit" : "a plain number"}, ${portal.viaUnitList ? "the portal through the bare number's unit list" : "the portal directly"}, ${bare}, the portal lists ${portal.raw.length === 0 ? "no days" : "days"}`
        )
        return "portalFindsKlikoMisses" satisfies Outcome
      }
      return (sampled.hasSuffix ? "missedSuffix" : "missedPlain") satisfies Outcome
    }
    const at = resolved.success
    if (at.collector.id !== collectorId) return "elsewhere" satisfies Outcome
    const to = PlainDate.addDays(today, 400)
    const listed = yield* Effect.result(tallies.timing.measure("pickups", calendar.pickups(at, { from, to })))
    const portal = yield* oracle(sampled.input)
    if (!portal.known) {
      // Which path gave up, and whether the home is a unit; with no unit list, what Kliko tells the unit against
      // the portal's days for the bare number. Fixed words and counts, never the address.
      const kliko = listed._tag === "Success" && listed.success.length > 0
        ? Arr.dedupe(Arr.map(Arr.filter(listed.success, (p) => p.date <= to), (p) => `${p.date}|${PickupType.key(p.type)}`))
        : undefined
      const verdict = bareVerdict(kliko, portal.bareNumber?.filter((d) => d.slice(0, 10) <= to))
      // A unit only the data API knows, which Kliko answers (its days, or "cannot read" when it lists none): the
      // owner's acceptance of 17 December 2026, counted apart and bounded per run (`faithful`).
      const answer: KlikoAnswer = listed._tag === "Success"
        ? (listed.success.length > 0 ? "days" : "noDays")
        : listed.failure._tag === "CollectorUnavailable" && listed.failure.reason === "noDays"
        ? "noDays"
        : "error"
      if (countsAsApiOnly(portal.unknownBecause, answer)) {
        tallies.apiOnly.push(verdict)
        return "apiOnly" satisfies Outcome
      }
      const bare = isApiOnly(portal.unknownBecause) ? `; ${verdict}` : ""
      return yield* new OracleError({
        what: `the portal does not know an address Kliko found (${portal.unknownBecause ?? "no reason"}, ${sampled.hasSuffix ? "unit" : "plain"}${bare})`
      })
    }
    if (listed._tag === "Failure") {
      const error = listed.failure
      // An address with no days at all is answered "unavailable" until the registry says it was proven.
      if (error._tag === "CollectorUnavailable" && error.reason === "noDays") {
        unitList(portal, portal.days.length === 0)
        return (portal.days.length === 0 ? "emptyOnBoth" : "emptyInKlikoOnly") satisfies Outcome
      }
      return yield* Effect.fail(error)
    }
    const pickups = listed.success
    // Every day and stream the portal shows, and no other.
    const shown = Arr.dedupe(Arr.map(pickups, (p) => `${p.date}|${PickupType.key(p.type)}`))
    const fidelity = CoreTesting.compareDays(Arr.filter(portal.days, (d) => d.slice(0, 10) <= to), shown)
    tallies.fidelity.push(fidelity)
    unitList(portal, fidelity === "same")
    const unmapped = Arr.filter(pickups, (p) => PickupType.PickupType.guards.Unknown(p.type))
    tallies.seen.push(...Arr.map(unmapped, (p) => PickupType.key(p.type)))
    tallies.pairs.push(...pairUnknown(
      Arr.map(unmapped, (p) => ({ date: p.date, name: PickupType.key(p.type) })),
      Arr.map(portal.raw, (d) => ({ date: d.date, name: d.label }))
    ))
    if (pickups.length === 0) return (portal.days.length === 0 ? "emptyOnBoth" : "emptyInKlikoOnly") satisfies Outcome
    const regular = Arr.filter(pickups, (p) => !PickupType.PickupType.guards.Unknown(p.type) && !PickupType.PickupType.guards.Tree(p.type))
    if (regular.length === 0) return "seasonalOnly" satisfies Outcome
    const years = binYears(today, Arr.map(regular, (p) => p.date))
    if (years !== undefined) tallies.binYears.push(years)
    // In December, next year must be published: a pickup after January. The rest of the year the
    // calendar must still run ahead (a pickup more than two weeks out).
    const reach = CoreTesting.reach(today, CoreTesting.windowAt(calendar.collectors, at))
    tallies.stopped.push(CoreTesting.stoppedTypes(regular, today, CoreTesting.windowAt(calendar.collectors, at)))
    if (Arr.some(regular, (p) => p.date > reach)) return "nextYear" satisfies Outcome
    const last = Arr.reduce(regular, "", (max, p) => (p.date > max ? p.date : max))
    tallies.ending.push(`${Arr.dedupe(Arr.map(regular, (p) => PickupType.key(p.type))).join("+")} until ${last.slice(0, 7)}`)
    return "thisYearOnly" satisfies Outcome
  }).pipe(
    Effect.catch((error): Effect.Effect<Outcome> =>
      Effect.succeed(
        // Our own fixed wording, never response content: safe to count.
        error._tag === "CollectorUnavailable"
          ? LiveOutcome.failed(error) satisfies Outcome
          : error._tag === "OracleError"
          ? `failed:oracle ${error.what}` satisfies Outcome
          : `failed:${error._tag}` satisfies Outcome
      ))
  )

/**
 * For an organisation whose residents get one printed calendar for the whole municipality, not one per address
 * (`WEEK_PATTERNS`, the owner's decision of 17 December 2026): every sampled home must be found, at this collector,
 * with days on one weekday that are exactly the printed calendar's for that weekday (`judge`). No portal can confirm
 * a "not found" here, so every one fails.
 */
const classifyByPattern = (target: Target, pattern: WeekPattern, sampled: LiveSample.Sampled, tallies: Tallies) =>
  Effect.gen(function*() {
    const calendar = yield* Calendar.Calendar
    const today = yield* PlainDate.today()
    const resolved = yield* Effect.result(tallies.timing.measure("resolve", calendar.resolve(sampled.input)))
    if (resolved._tag === "Failure") {
      const error = resolved.failure
      if (error._tag !== "AddressNotFound" && error._tag !== "AmbiguousAddress") return yield* Effect.fail(error)
      return `failed:${error._tag}, ${sampled.hasSuffix ? "a unit" : "a plain number"}, and no oracle can confirm it` satisfies Outcome
    }
    const at = resolved.success
    if (at.collector.id !== target.collector) return "elsewhere" satisfies Outcome
    const window = { from: today, to: PlainDate.addDays(today, 400) }
    const listed = yield* Effect.result(tallies.timing.measure("pickups", calendar.pickups(at, window)))
    if (listed._tag === "Failure") {
      const error = listed.failure
      // The printed calendar gives every home its days: none in Kliko is answered "unavailable", counted apart and
      // bounded with the other empty homes at the share the owner accepted (`emptyShare.ts`).
      if (error._tag === "CollectorUnavailable" && error.reason === "noDays") return "emptyUnreadable" satisfies Outcome
      return yield* Effect.fail(error)
    }
    const pickups = listed.success
    const shown = Arr.dedupe(Arr.map(pickups, (p) => `${p.date}|${PickupType.key(p.type)}`))
    const verdict = judge(pattern, shown, window)
    tallies.fidelity.push(verdict)
    tallies.weekdays.push(`${verdict === "same" ? "same" : "differs"} ${homeWeekday(pattern, shown, window)}`)
    tallies.seen.push(...Arr.map(Arr.filter(pickups, (p) => PickupType.PickupType.guards.Unknown(p.type)), (p) => PickupType.key(p.type)))
    const regular = Arr.filter(pickups, (p) => !PickupType.PickupType.guards.Unknown(p.type) && !PickupType.PickupType.guards.Tree(p.type))
    if (regular.length === 0) return "seasonalOnly" satisfies Outcome
    const reach = CoreTesting.reach(today, CoreTesting.windowAt(calendar.collectors, at))
    tallies.stopped.push(CoreTesting.stoppedTypes(regular, today, CoreTesting.windowAt(calendar.collectors, at)))
    if (Arr.some(regular, (p) => p.date > reach)) return "nextYear" satisfies Outcome
    const last = Arr.reduce(regular, "", (max, p) => (p.date > max ? p.date : max))
    tallies.ending.push(`${Arr.dedupe(Arr.map(regular, (p) => PickupType.key(p.type))).join("+")} until ${last.slice(0, 7)}`)
    return "thisYearOnly" satisfies Outcome
  }).pipe(
    Effect.catch((error): Effect.Effect<Outcome> =>
      Effect.succeed(
        // Our own fixed wording, never response content: safe to count.
        error._tag === "CollectorUnavailable" ? LiveOutcome.failed(error) satisfies Outcome : `failed:${error._tag}` satisfies Outcome
      ))
  )

const count = (outcomes: ReadonlyArray<Outcome>, outcome: Outcome) => Arr.filter(outcomes, (o) => o === outcome).length

/** Asks about `samples` random addresses in an area, one at a time; returns counts only. */
const sample = (target: Target, area: LiveSample.Area, samples: number) =>
  Effect.gen(function*() {
    const tallies: Tallies = { timing: sampleTiming(), seen: [], fidelity: [], ending: [], unitList: [], pairs: [], apiOnly: [], misses: [], weekdays: [], stopped: [], binYears: [] }
    const sampled = yield* tallies.timing.measure("draw", LiveSample.randomAddresses(area, samples))
    const pattern = WEEK_PATTERNS[target.collector]
    const attempt = (s: LiveSample.Sampled) =>
      pattern === undefined ? classify(target, s, tallies) : classifyByPattern(target, pattern, s, tallies)
    // After a 403 or 429 a home is neither asked again nor followed by others (`latch`): each later one is stopped, unasked.
    const retried = yield* askEach(latch, sampled, attempt, PACE)
    const outcomes = CoreTesting.outcomesOf(retried)
    const bins = countBinYears(tallies.binYears)
    const today = yield* PlainDate.today()
    return {
      timing: tallies.timing.totals,
      tried: outcomes.length,
      withSuffix: Arr.filter(sampled, (x) => x.hasSuffix).length,
      nextYear: count(outcomes, "nextYear"),
      thisYearOnly: count(outcomes, "thisYearOnly"),
      thisYearOnlyEnding: tallies.ending,
      stoppedTypes: CoreTesting.countStopped(tallies.stopped),
      seasonalOnly: count(outcomes, "seasonalOnly"),
      /** Of the homes with bin days: with a day left this year, next year, and both (`treeOnly.ts`). */
      bins,
      /** In December, the homes with a bin day left this year and none next year (`treeOnly.ts`). */
      decemberWithoutNextYear: decemberWithoutNextYear(today, bins),
      emptyOnBoth: count(outcomes, "emptyOnBoth"),
      emptyInKlikoOnly: count(outcomes, "emptyInKlikoOnly"),
      emptyUnreadable: count(outcomes, "emptyUnreadable"),
      /** The homes with no days at all, for the nightly summary's "No schedule" column (the bound in `emptyShare.ts`). */
      noSchedule: count(outcomes, "emptyOnBoth") + count(outcomes, "emptyUnreadable"),
      elsewhere: count(outcomes, "elsewhere"),
      missedPlain: count(outcomes, "missedPlain"),
      missedSuffix: count(outcomes, "missedSuffix"),
      portalFindsKlikoMisses: count(outcomes, "portalFindsKlikoMisses"),
      portalFindsKlikoMissesHow: tallies.misses,
      apiOnly: count(outcomes, "apiOnly"),
      apiOnlyVerdicts: tallies.apiOnly,
      failed: Arr.filter(outcomes, (o) => o.startsWith("failed:")),
      flaky: CoreTesting.flakyOf(retried),
      unknownTypes: Arr.dedupe(tallies.seen),
      unknownCodePairs: Arr.dedupe(tallies.pairs),
      sameDaysAsPortal: Arr.filter(tallies.fidelity, (f) => f === "same").length,
      differentDays: Arr.filter(tallies.fidelity, (f) => f !== "same"),
      /** Homes the oracle found through the bare number's unit list, and of those, the ones where Kliko agreed (no days on both counts). */
      unitFallback: tallies.unitList.length,
      unitFallbackSame: Arr.filter(tallies.unitList, (agreed) => agreed).length,
      /** Against a printed calendar: homes per verdict and weekday ("same Fri": 4), counts only. */
      byWeekday: Arr.reduce(tallies.weekdays, {} as Record<string, number>, (acc, k) => ({ ...acc, [k]: (acc[k] ?? 0) + 1 }))
    }
  })

/**
 * A collector compared with a printed calendar whose year has passed: "due", a calendar to transcribe, before anything
 * is asked (the nightly summary lists it apart from faults).
 */
const dueTranscription = (target: Target) =>
  Effect.gen(function*() {
    const ended = endedPattern(target.collector, yield* PlainDate.today())
    if (ended !== undefined) {
      assert.fail(`due: the printed calendar for ${ended.year} has ended: transcribe the next one into test/weekPattern.ts`)
    }
  })

/** `KLIKO_LIVE_SAMPLES` homes per municipality (6 nightly, 30 to admit), and a third of that per unit stratum. */
const SAMPLES = Number(process.env["KLIKO_LIVE_SAMPLES"] ?? "4")
const UNIT_SAMPLES = unitSamples(SAMPLES)

/** Counts only: one JSON line per municipality and stratum, for VERIFICATION.md and the nightly summary. */
const report = (line: Record<string, unknown>) => LiveSample.report({ entry: "burgerportaal", ...line })

type Tally = Effect.Success<ReturnType<typeof sample>>

/** Every sample's counts tonight, before it is judged, so a collector's `apiOnly` is summed over all its tests. */
const night: Array<Run> = []
/** Every sample's homes with no days tonight, per collector, municipality and stratum, summed below (`nightAllowed`). */
const nightEmpty: Array<{ readonly collector: string; readonly stratum: string; readonly municipality: string; readonly tried: number; readonly empty: number }> = []
const counted = (target: Target, stratum: string, tally: Tally) => {
  // Judged homes only: a failed or stopped home is no evidence for or against a night-wide bound. A flaky one is judged
  // by its second answer.
  night.push({ collector: target.collector, tried: judgedHomes(tally), apiOnly: tally.apiOnly })
  // A stratum the owner accepted unproven is reported only: never in its collector's sum.
  if (isUnproven(EMPTY_ACCEPTED, target.collector, target.municipality.code, stratum)) return
  nightEmpty.push({
    collector: target.collector,
    stratum,
    municipality: target.municipality.code,
    tried: judgedHomes(tally),
    empty: tally.emptyOnBoth + tally.emptyUnreadable
  })
}

/** What every stratum must show: nothing failed, the portal's days exactly, nothing the portal finds and Kliko misses. */
const faithful = (target: Target, tally: Tally) => {
  assert.deepStrictEqual(tally.failed, [], "no lookup failed")
  assert.deepStrictEqual(tally.differentDays, [], "Kliko shows exactly the days and streams the portal shows")
  assert.strictEqual(tally.portalFindsKlikoMisses, 0, "no address the portal finds is 'not found' in Kliko")
  // Units only the data API knows are judged per collector over the whole night (the last tests below), not here.
  assert.strictEqual(tally.emptyInKlikoOnly, 0, "every home with no days in Kliko has none on the portal either")
  assert.strictEqual(tally.elsewhere, 0, "no address resolves at another collector")
  assert.strictEqual(tally.thisYearOnly, 0, "no address has pickups this year but none next year")
  // An unmapped code is "check with your collector": a new one must be looked at, not passed quietly.
  assert.deepStrictEqual(Arr.difference(tally.unknownTypes, knownUnmapped(target.collector)), [], "every code BurgerPortaal dates is mapped or known")
  // A watched organisation (`treeOnly.ts`): a home with a bin day left in December and none next year fails, even where
  // another rule would let it through. Its tree-only homes are counted (`seasonalOnly`) and shown to the owner.
  if (TREE_ONLY_WATCH.has(target.collector)) {
    assert.strictEqual(tally.decemberWithoutNextYear, 0, "no home has a bin day left in December and none next year")
  }
}

/**
 * A cell's own bound, for its counts line, as `withinEmpty` asserts it;
 * "unproven" where the owner accepted the stratum unproven.
 */
const emptyAllowedHere = (target: Target, stratum: string, tally: Tally): number | "unproven" =>
  isUnproven(EMPTY_ACCEPTED, target.collector, target.municipality.code, stratum)
    ? "unproven"
    : emptyAllowed(EMPTY_ACCEPTED, target.collector, target.municipality.code, stratum, tally.tried)

/**
 * Homes with no days at all (on both sides, or against a printed calendar), in one municipality and stratum: within a
 * binomial bound at the share the owner accepted in its admission, with its margin (`emptyShare.ts`); none where no
 * share is recorded, at any size. Asserted at every sample size (the owner's decision of 18 December 2026); at the
 * nightly sample only nine municipalities' random homes have teeth (`NIGHTLY_TEETH`), and the collector's sum over the
 * night is judged below too. A stratum the owner accepted unproven is reported only, at any size.
 */
const withinEmpty = (target: Target, stratum: string, tally: Tally) => {
  const verdict = cellVerdict(EMPTY_ACCEPTED, target.collector, target.municipality.code, stratum, { tried: tally.tried, empty: tally.emptyOnBoth + tally.emptyUnreadable })
  assert.isUndefined(verdict, verdict)
}

/** One municipality to check: who should answer there, its portal slug, and its first day when it starts later. */
interface Target {
  readonly collector: string
  readonly slug: string
  readonly municipality: { readonly code: string; readonly name: string }
  readonly firstDay?: string
}

const served: ReadonlyArray<Target> = Arr.flatMap(Registry.entries, (entry): ReadonlyArray<Target> => {
  const slug = slugOf(entry.website) ?? entry.id
  // A municipality an organisation takes over is in `served` too (the Calendar requires it): check it once, from its first day.
  const starting = Arr.map(entry.starts, (s) => s.municipality.code)
  return [
    ...Arr.map(Arr.filter(entry.served, (m) => !starting.includes(m.code)), (municipality) => ({ collector: entry.id, slug, municipality })),
    ...Arr.map(entry.starts, (start) => ({ collector: entry.id, slug, municipality: start.municipality, firstDay: start.firstDay }))
  ]
})

/** Units by kind: BurgerPortaal's API writes the letter and the addition in one field, the portal keeps them apart. */
const STRATA = [
  { name: "units with a letter", filter: "huisletter:[* TO *] AND -huisnummertoevoeging:[* TO *]" },
  { name: "units with an addition", filter: "huisnummertoevoeging:[* TO *] AND -huisletter:[* TO *]" },
  { name: "units with a letter and an addition", filter: "huisletter:[* TO *] AND huisnummertoevoeging:[* TO *]" }
]

/**
 * Neighbours this organisation does not collect for: its API must not answer for their addresses.
 * Required: every organisation that serves a municipality names at least one, or the live test fails.
 */
const NEIGHBOURS: Record<string, ReadonlyArray<Neighbour>> = {
  // Around RMN's area: Utrecht (another BurgerPortaal organisation), De Bilt (PreZero, then ROVA), Amersfoort, Lopik.
  rmn: [{ code: "0344", name: "Utrecht" }, { code: "0310", name: "De Bilt" }, { code: "0307", name: "Amersfoort" }, { code: "0331", name: "Lopik" }],
  "gemeente-utrecht": [
    { code: "0310", name: "De Bilt" },
    { code: "1904", name: "Stichtse Vecht" },
    { code: "0356", name: "Nieuwegein (RMN, on BurgerPortaal too)" }
  ],
  "gemeente-assen": [{ code: "1680", name: "Aa en Hunze" }, { code: "1731", name: "Midden-Drenthe" }, { code: "1730", name: "Tynaarlo" }],
  "gemeente-groningen": [{ code: "1969", name: "Westerkwartier" }, { code: "1730", name: "Tynaarlo" }],
  // Around Tilburg and Oisterwijk: Heusden and Vught (Afvalstoffendienst, on Opzet).
  bat: [
    { code: "0797", name: "Heusden" },
    { code: "0865", name: "Vught" },
    // Around Goirle: Hilvarenbeek and Alphen-Chaam.
    { code: "0798", name: "Hilvarenbeek" },
    { code: "1723", name: "Alphen-Chaam" }
  ],
  // Around Breda: Etten-Leur, Oosterhout (Afvalinfolijn), Gilze en Rijen and Alphen-Chaam.
  "gemeente-breda": [
    { code: "0777", name: "Etten-Leur" },
    { code: "0826", name: "Oosterhout" },
    { code: "0784", name: "Gilze en Rijen" },
    { code: "1723", name: "Alphen-Chaam" },
    // Around Altena and Moerdijk: Gorinchem, Drimmelen, Halderberge.
    { code: "0512", name: "Gorinchem" },
    { code: "1719", name: "Drimmelen" },
    { code: "1655", name: "Halderberge" }
  ],
  // Around Leiden: Leiderdorp, Oegstgeest, Voorschoten and Zoeterwoude.
  "gemeente-leiden": [
    { code: "0547", name: "Leiderdorp" },
    { code: "0579", name: "Oegstgeest" },
    { code: "0626", name: "Voorschoten" },
    { code: "0638", name: "Zoeterwoude" }
  ],
  // Around Nijkerk: Putten, Barneveld, Amersfoort and Bunschoten.
  "gemeente-nijkerk": [
    { code: "0273", name: "Putten" },
    { code: "0203", name: "Barneveld" },
    { code: "0307", name: "Amersfoort" },
    { code: "0313", name: "Bunschoten" }
  ],
  // Around Barendrecht, Albrandswaard and Ridderkerk: Rotterdam (MijnAfvalwijzer), Zwijndrecht (HVC), Hoeksche Waard
  // and Hendrik-Ido-Ambacht.
  "bar-afvalbeheer": [
    { code: "0599", name: "Rotterdam" },
    { code: "0642", name: "Zwijndrecht" },
    { code: "1963", name: "Hoeksche Waard" },
    { code: "0531", name: "Hendrik-Ido-Ambacht" }
  ]
}
/** Each serving organisation's neighbours, once per organisation however many municipalities it serves. */
const neighbours = Arr.flatMap(
  Arr.dedupe(Arr.map(served, (s) => s.collector)),
  (collector) => Arr.map(NEIGHBOURS[collector] ?? [], (n) => ({ collector, ...n }))
)

describe.runIf(LIVE)("live", () => {
  layer(stack, { excludeTestServices: true })((it) => {
    it.effect.skipIf(served.length === 0)("has an API key: without one every collector is withdrawn and nothing here can be proven", () =>
      Effect.gen(function*() {
        assert.isTrue((yield* Burgerportaal).configured, "BURGERPORTAAL_API_KEY is set")
      }))

    it("every organisation that serves a municipality names its neighbours", () => {
      assert.deepStrictEqual(missingNeighbours(Arr.map(served, (s) => s.collector), NEIGHBOURS), [])
    })

    it.effect.each(served)("$collector: $municipality.name", (target) =>
      Effect.gen(function*() {
        const { municipality } = target
        yield* dueTranscription(target)
        // A sample that stops before it is judged still writes its line, naming why (see `stopped.ts`): a zero count, never a pass.
        const tally = yield* reportIfStopped(sample(target, { code: municipality.code }, SAMPLES), sampleLimit(SAMPLES), (reason) =>
          report({ code: municipality.code, tried: 0, failed: [`stopped: ${reason}`] }))
        report({ code: municipality.code, ...tally, noScheduleAllowed: emptyAllowedHere(target, RANDOM, tally) })
        counted(target, RANDOM, tally)
        faithful(target, tally)
        withinEmpty(target, RANDOM, tally)
        assert.isAbove(tally.nextYear, 0, "random addresses here resolve with next year's pickups")
      }), timeoutFor(SAMPLES))

    it.effect.each(Arr.flatMap(served, (s) => Arr.map(STRATA, (stratum) => ({ ...s, stratum }))))(
      "$collector: $municipality.name, $stratum.name",
      ({ stratum, ...target }, ctx) =>
        Effect.gen(function*() {
          const { municipality } = target
          yield* dueTranscription(target)
          const area = { code: municipality.code, filter: stratum.filter }
          // A stratum with fewer addresses than a sample is skipped, never sampled with repeats: the test is marked
          // skipped (never a pass), and its count goes to the report, which the nightly summary lists apart.
          // One deadline over the count and the sample together (`stopped.ts`): a stratum that stops names why.
          const { holds, tally } = yield* reportIfStopped(
            Effect.gen(function*() {
              const holds = yield* LiveSample.available(area)
              if (LiveSample.tooFew(holds, UNIT_SAMPLES)) return { holds, tally: undefined }
              return { holds, tally: yield* sample(target, area, UNIT_SAMPLES) }
            }),
            sampleLimit(UNIT_SAMPLES),
            (reason) => report({ code: municipality.code, stratum: stratum.name, tried: 0, failed: [`stopped: ${reason}`] })
          )
          if (tally === undefined) {
            report({ code: municipality.code, stratum: stratum.name, skipped: "too few addresses with a postcode", available: holds })
            return yield* Effect.sync(() => ctx.skip(`too few addresses with a postcode (${holds})`))
          }
          report({ code: municipality.code, stratum: stratum.name, ...tally, noScheduleAllowed: emptyAllowedHere(target, stratum.name, tally) })
          counted(target, stratum.name, tally)
          faithful(target, tally)
          withinEmpty(target, stratum.name, tally)
        }),
      timeoutFor(UNIT_SAMPLES)
    )

    // Each unit the portal shows but Kliko calls "not found": what the data API lists under its number, in counts,
    // field names and shapes only (`rows.ts`), so a reading Kliko could make exactly can be told from a missing unit.
    it.effect("the data API's rows for each unit the portal shows and Kliko misses, as counts and shapes", () =>
      Effect.gen(function*() {
        if (missedUnits.length === 0) return
        const ask = yield* Rows.make.pipe(Effect.provide(Layer.mergeAll(configLayer, Pdok.layerRegister().pipe(Layer.provide(http)))))
        const seen = yield* Effect.forEach(missedUnits, ({ collector, unit }) => {
          const entry = Registry.entries.find((e) => e.id === collector)
          // One lookup every 3 seconds at most: the floor under 21south's conditions (a faster pass met a 429).
          return entry === undefined
            ? Effect.succeed(`${collector}: no entry`)
            : latch.halted()
            ? Effect.succeed(`${collector}: ${latch.stopped()}`)
            // Guarded: a 403 or 429 here stops the pass and, through the latch, every lookup after it.
            : latch.guard(diagnosticRefusal(Effect.map(ask(entry.organisationId, unit), (d) => `${collector}: ${d}`))).pipe(
              Effect.tap(() => latch.halted() ? Effect.void : Effect.sleep(PACE))
            )
        })
        report({ stratum: "missed units", rows: seen })
        assert.isFalse(latch.halted(), "21south answered HTTP 403 or 429 tonight, or could not be reached: the diagnostic stopped (see refusal.ts)")
      }), 120_000)

    // Opt-in (`KLIKO_LIVE_SHAPES=1`): whether each organisation's data API writes a letter and an addition with a
    // space between them, and nothing else, counted over every register unit under sampled numbers (`rows.ts`). The
    // evidence for telling Albrandswaard's colliding units apart; counts only, never a unit.
    it.effect.skipIf(process.env["KLIKO_LIVE_SHAPES"] !== "1")("the data API's way of writing units, per organisation, as counts", () =>
      Effect.gen(function*() {
        const count = yield* Rows.makeConvention.pipe(Effect.provide(Layer.mergeAll(configLayer, Pdok.layerRegister().pipe(Layer.provide(http)))))
        const areas = Arr.flatMap(Registry.entries, (entry) =>
          Arr.flatMap([...entry.served, ...Arr.map(entry.excluded, (x) => x.municipality), ...Arr.map(entry.starts, (x) => x.municipality)], (m: { readonly code: string }) =>
            Arr.map(STRATA, (stratum) => ({ entry, code: m.code, stratum }))))
        // `KLIKO_LIVE_SHAPES_CODES` (comma-separated CBS codes) narrows the pass; one lookup every 3 seconds.
        const only = (process.env["KLIKO_LIVE_SHAPES_CODES"] ?? "").split(",").filter((c) => c !== "")
        yield* Effect.forEach(Arr.filter(areas, (a) => only.length === 0 || only.includes(a.code)), ({ entry, code, stratum }) =>
          Effect.gen(function*() {
            const sums = yield* Effect.forEach(Arr.makeBy(5, (i) => i), () =>
              LiveSample.someAddress({ code, filter: stratum.filter }).pipe(
                Effect.flatMap((sampled) => count(entry.organisationId, sampled.input)),
                Effect.tap(() => Effect.sleep(PACE)),
                // A failed draw is counted; PDOK refusing one (403, 429) ends the pass and fails it.
                Effect.catchIf(
                  (error) => error._tag === "SampleFailed" && !LiveSample.isRefused(error),
                  (): Effect.Effect<Record<string, number>> => Effect.succeed({ "sample failed": 1 })
                )
              ))
            const total = Arr.reduce(sums, {} as Record<string, number>, (acc, one) =>
              Object.fromEntries([...new Set([...Object.keys(acc), ...Object.keys(one)])].map((k) => [k, (acc[k] ?? 0) + (one[k] ?? 0)])))
            report({ stratum: `shapes: ${stratum.name}`, collector: entry.id, code, numbers: sums.length, units: total })
          }), { discard: true })
      }), 7_200_000)

    // Units only the data API knows: accepted by the owner on 17 December 2026, at most 1 in 30 of each collector's
    // homes tonight, summed over its tests above (they run first, in order).
    it.each(Arr.map(Arr.dedupe(Arr.map(served, (s) => s.collector)), (collector) => ({ collector })))("$collector: at most 1 in 30 of its homes tonight known to the data API only", ({ collector }) => {
      assert.isFalse(latch.halted(), "21south answered HTTP 403 or 429 tonight, or could not be reached: the night's homes are not all judged, so this bound cannot pass")
      const sum = perCollector(night).find((s) => s.collector === collector) ?? { collector, tried: 0, apiOnly: 0 }
      assert.isTrue(nightWithinBound(sum), `at most 1 in ${API_ONLY_RATE} homes is known to the data API only (${sum.apiOnly} of ${sum.tried})`)
    })

    // Homes with no days, per collector and stratum over the night: summed over its municipalities' samples above
    // (they run first, in order), against the sum of their binomials (`emptyShare.ts`). This sees a collector-wide outage.
    it.each(Arr.flatMap(Arr.dedupe(Arr.map(served, (s) => s.collector)), (collector) =>
      Arr.map([RANDOM, ...Arr.map(STRATA, (s) => s.name)], (stratum) => ({ collector, stratum }))))(
      "$collector: $stratum tonight, homes with no days within the bound",
      ({ collector, stratum }) => {
        assert.isFalse(latch.halted(), "21south answered HTTP 403 or 429 tonight, or could not be reached: the night's homes are not all judged, so this bound cannot pass")
        const rows = nightEmpty.filter((r) => r.collector === collector && r.stratum === stratum)
        const allowed = nightAllowed(EMPTY_ACCEPTED, collector, stratum, rows)
        const empty = rows.reduce((sum, r) => sum + r.empty, 0)
        const tried = rows.reduce((sum, r) => sum + r.tried, 0)
        assert.isAtMost(empty, allowed, `at most ${allowed} of ${tried} homes tonight have no days (${stratum}): ${empty}`)
      }
    )

    it.effect.each(neighbours)("$collector: $name is not its own", ({ collector: id, code }) =>
      Effect.gen(function*() {
        const entry = Registry.entries.find((e) => e.id === id)
        if (entry === undefined) return assert.fail("no such entry")
        const collector = toCollector(entry, yield* Burgerportaal)
        const timed = yield* Effect.forEach(Arr.makeBy(4, () => code), (c) =>
          LiveSample.someAddress({ code: c }).pipe(
            Effect.flatMap((s) => Effect.orDie(Address.toQuery(s.input))),
            Effect.flatMap((query) =>
              latch.guard(collector.findAddresses(query).pipe(
                // Reduced to a tag first: a surprise success would otherwise print the address.
                Effect.map(() => "found"),
                // Not found, or placed in a municipality this collector does not serve: both refuse the neighbour.
                Effect.catch((error) => Effect.succeed(neighbourVerdict(error)))
              )).pipe(Effect.timed)),
            Effect.tap(() => latch.halted() ? Effect.void : Effect.sleep(PACE))
          ))
        const outcomes = Arr.map(timed, ([, verdict]) => verdict)
        report({
          code,
          stratum: "neighbour",
          collector: id,
          refused: Arr.filter(outcomes, (o) => o === "refused").length,
          tried: outcomes.length,
          // Counts and fixed words only: each lookup's verdict other than "refused", and how long each lookup took.
          verdicts: Arr.filter(outcomes, (o) => o !== "refused"),
          ms: Arr.map(timed, ([took]) => Math.round(Duration.toMillis(took)))
        })
        assert.deepStrictEqual(outcomes, ["refused", "refused", "refused", "refused"])
      }), 90_000)

    it.effect("a house number that does not exist, and a unit that does not exist, are AddressNotFound", () =>
      Effect.gen(function*() {
        const [first] = served
        if (first === undefined) return
        const entry = Registry.entries.find((e) => e.id === first.collector)
        if (entry === undefined) return assert.fail("no such entry")
        const collector = toCollector(entry, yield* Burgerportaal)
        const sampled = yield* LiveSample.someAddress({ code: first.municipality.code })
        // No real address has the number 99999 or the addition ZZ9.
        const outcomes = yield* Effect.forEach([{ houseNumber: "99999" }, { houseNumber: String(sampled.input.houseNumber), addition: "ZZ9" }], (input) =>
          Effect.orDie(Address.toQuery({ postCode: sampled.input.postCode, ...input })).pipe(
            Effect.flatMap((query) =>
              latch.guard(collector.findAddresses(query).pipe(
                Effect.map(() => "found"),
                // The detail is fixed wording (an HTTP status, never a value), so a 403 or 429 here sets the latch too.
                Effect.catch((e) => Effect.succeed(e._tag === "CollectorUnavailable" ? `${e._tag} (${e.detail})` : e._tag))
              ))),
            Effect.tap(() => latch.halted() ? Effect.void : Effect.sleep(PACE))
          ))
        assert.deepStrictEqual(outcomes, ["AddressNotFound", "AddressNotFound"])
      }), 30_000)
  })
})

// Outside the stack: a reminder needs neither the key nor an account, so it is listed even when nothing is served.
describe.runIf(LIVE)("live: dated starts", () => {
  it.live("dated starts: listed, and kept once the first day has passed", () =>
    Effect.gen(function*() {
      const reminders = startReminders(Registry.entries, yield* PlainDate.today())
      // One line per start in the summary: "not yet" until its first day, "switched" after, never due (see starts.ts).
      Arr.forEach(reminders, (r) =>
        r.passed ? PublicationWatch.switched({ watch: r.watch, code: r.code }) : PublicationWatch.remind({ watch: r.watch, code: r.code, due: false }))
    }))
})
