/**
 * Contract test against the real sites: the proof behind the registry, and
 * the canary for upstream drift. Skipped unless `KLIKO_LIVE=1`.
 *
 * For every served municipality (Borsele, Goes) it picks random addresses
 * from PDOK at run time and asks the full stack (PDOK locator, PDOK's address
 * register, the collectors) about them; for Goes also a sample of units with
 * an addition, counted on their own. Every "not found" is checked against the
 * site's own result page for the exact unit, which must not know it either.
 * It also asks each site about register-listed addresses in its neighbours
 * (each must come back "not found" from the result page's redirect), and
 * about a number, a letter and an addition that do not exist.
 *
 * The oracle shares no code with the SDK and does not read the calendar
 * files: it reads the municipality's printable calendar, the PDF the result
 * page offers per year. The PDF draws the year as a grid of day numbers with
 * an icon in each collection day's cell; the oracle finds each icon's day
 * from its position, and which stream an icon is from the result page's own
 * "Eerstvolgende inzameldata" (the days per stream, under the stream's name),
 * named with the oracle's own table. An icon only on days the page strikes
 * out (Goes marks a moved collection's old day) is not a collection. Kliko
 * must show exactly these days, from today on.
 *
 * Addresses are never written down or logged: only counts are, and the names
 * of streams no rule covers. Nor are the PDFs' titles (they hold the address).
 * About seven requests to a site per address, paced to about one a second.
 *
 *   KLIKO_LIVE=1 bunx vitest run packages/icalendar/test/live.test.ts
 *   KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=30 ...                 # more addresses per municipality
 *   KLIKO_LIVE=1 KLIKO_LIVE_REPORT=/tmp/icalendar.jsonl ...  # counts per municipality, one JSON line each
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Calendar, PlainDate, ResponseCache } from "@kliko/core"
import { Pdok } from "@kliko/pdok"
import { LiveOutcome, LiveSample, PublicationWatch } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import * as Layer from "effect/Layer"
import { collectors, ICalendar, Registry, toCollector } from "../src/index.ts"
import { unitsVerdict, unknownProblems, withinOneIn } from "./outcome.ts"
import { RECHECKS, recheckDue } from "./rechecks.ts"
import { entryOf, failedOf, KNOWN_UNMAPPED, latchOf, sample } from "./liveClassify.ts"
import { controlProblems } from "./siteForm.ts"

const http = FetchHttpClient.layer
const sdk = ICalendar.layer.pipe(Layer.provide(Pdok.layerRegister()), Layer.provide(http))

/** The full stack: PDOK routes and lists addresses, the collectors answer. */
const stack = Calendar.layer(collectors).pipe(
  Layer.provide(ResponseCache.layerNone),
  Layer.provide(Pdok.layer().pipe(Layer.provide(http))),
  Layer.provideMerge(sdk),
  Layer.provideMerge(http)
)

const SAMPLES = Number(process.env["KLIKO_LIVE_SAMPLES"] ?? "4")
const timeoutFor = (samples: number) => 120_000 + samples * 25_000

const report = (line: Record<string, unknown>) => LiveSample.report({ entry: "icalendar", ...line })

/**
 * A sample's line, and its form control's own line when the control failed (no `tried`): the summary files that
 * failure with the others, and the night's counts never take it for a home.
 */
const reportSample = (line: Record<string, unknown>, tally: Tally) => {
  report({ ...line, ...tally })
  if (tally.controlFailed.length > 0) report({ code: line["code"], stratum: "form control", failed: tally.controlFailed })
}

const served = Arr.flatMap(Registry.entries, (entry) => Arr.map(entry.served, (municipality) => ({ collector: entry.id, municipality })))

type Tally = Effect.Success<ReturnType<typeof sample>>

/** Every rule but the 1 in 30, which `nextYearVerdict` judges: these fail at once, on the first sample and on a recheck. */
/** Plain addresses a site may not know, 1 in this many, by collector without `unlisted`: the owner's decision of 17 December 2026. Absent: none. */
const PLAIN_NOT_FOUND: Record<string, number> = { goes: 20 }

/** Plain addresses Borsele's calendar may not list, 1 in this many: the owner's decision of 18 December 2026. */
const NOT_LISTED_RATE = 30

/** Homes whose linked year redirects at the site as well, 1 in this many at most: the owner's decision of 17 December 2026. */
const UPSTREAM_302_RATE = 30

const strict = (collector: string, tally: Tally) => {
  assert.deepStrictEqual(Arr.flatMap(tally.formControl, (c) => controlProblems(c)), [], "the site's own form knows a home Kliko found")
  assert.deepStrictEqual(tally.failed, [], "no lookup failed")
  assert.deepStrictEqual(tally.differentDays, [], "Kliko shows exactly the days and streams the municipality's printable calendar shows")
  assert.strictEqual(tally.elsewhere, 0, "no address resolves at another collector")
  // Addresses the site does not know (`outcome.ts`, offline-tested): Borsele's are NotListed (the owner's decision of
  // 18 December 2026), Goes's "not found" (17 December 2026); each was confirmed with the site's own form.
  assert.deepStrictEqual(
    unknownProblems({ plain: tally.tried - tally.withSuffix, ...tally }, {
      unlisted: Arr.isReadonlyArrayNonEmpty(entryOf(collector).unlisted),
      notListedRate: NOT_LISTED_RATE,
      plainRate: PLAIN_NOT_FOUND[collector]
    }),
    [],
    `addresses the site does not know (${tally.missedPlain} plain not found, ${tally.notListedPlain} plain not listed, of ${tally.tried - tally.withSuffix} plain)`
  )
  // A year whose file the site's own link redirects too, the owner's decision of 17 December 2026: at most 1 in UPSTREAM_302_RATE homes.
  assert.isTrue(withinOneIn(tally.upstream302, tally.tried, UPSTREAM_302_RATE), `at most 1 in ${UPSTREAM_302_RATE} homes gets a redirect for a linked year (${tally.upstream302} of ${tally.tried})`)
  assert.isAbove(tally.nextYear, 0, "random addresses here resolve with next year's pickups")
  assert.deepStrictEqual(Arr.difference(tally.unknownTypes, KNOWN_UNMAPPED), [], "every name the files list is mapped or known")
}

/** A recheck's own limit: 30 fresh homes and more at about seven requests a second apart each. */
const RECHECK_LIMIT = LiveSample.recheckLimit(12_000)

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: every served municipality", () => {
  it.live.each(served)("$collector: $municipality.name", ({ collector, municipality }) =>
    Effect.gen(function*() {
      const samples = yield* LiveSample.samplesWanted
      const tally = yield* sample(collector, { code: municipality.code }, samples)
      reportSample({ code: municipality.code }, tally)
      strict(collector, tally)
      // At most 1 in 30 sampled homes with a calendar may lack next year, the owner's decision (see VERIFICATION.md).
      // A nightly sample that breaks it is rechecked at 30 fresh homes and judged on those alone.
      const first = LiveSample.nextYearVerdict({ asked: samples, ...tally }, "first")
      if (first !== "recheck") return assert.strictEqual(first, "pass", LiveSample.verdictMessage(first))
      const recheck = yield* LiveSample.recheckSample((n) => sample(collector, { code: municipality.code }, n)).pipe(Effect.timeout(RECHECK_LIMIT))
      reportSample({ code: municipality.code, recheck: true }, recheck)
      strict(collector, recheck)
      const verdict = LiveSample.nextYearVerdict({ asked: LiveSample.RECHECK_DRAWS, ...recheck }, "recheck")
      assert.strictEqual(verdict, "pass", LiveSample.verdictMessage(verdict))
    }).pipe(Effect.provide(stack)), timeoutFor(SAMPLES) + RECHECK_LIMIT)
})

/** The rules every sample of Goes's units must keep, first and recheck alike: a unit never gets another unit's days. */
const unitGuards = (tally: Tally) => {
  assert.deepStrictEqual(Arr.flatMap(tally.formControl, (c) => controlProblems(c)), [], "the site's own form knows a unit Kliko found")
  assert.deepStrictEqual(tally.failed, [], "no lookup failed")
  assert.deepStrictEqual(tally.differentDays, [], "a unit's days are exactly its own printable calendar's")
  assert.strictEqual(tally.elsewhere, 0, "no unit resolves at another collector")
  assert.strictEqual(tally.additionsSameDays, tally.additionsResolved, "every resolved unit matches its own PDFs")
}

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: Goes's units with an addition", () => {
  it.live("each is answered as exactly that unit, with the days its own PDFs show, or not found; never another unit's", () =>
    Effect.gen(function*() {
      const area = { code: "0664", filter: "huisnummertoevoeging:*" }
      const samples = Math.max(6, Math.ceil(SAMPLES / 3))
      const tally = yield* sample("goes", area, samples)
      reportSample({ code: "0664", sample: "additions" }, tally)
      unitGuards(tally)
      // About half of Goes's units are unknown to it (the owner accepted it, 17 December 2026). A sample where none
      // resolves is rechecked with 30 fresh units and judged on those alone (the owner's decision of 18 December 2026).
      const first = unitsVerdict(tally.additionsResolved, "first")
      if (first !== "recheck") return
      const recheck = yield* sample("goes", area, LiveSample.RECHECK_HOMES).pipe(Effect.timeout(RECHECK_LIMIT))
      reportSample({ code: "0664", sample: "additions", recheck: true }, recheck)
      unitGuards(recheck)
      assert.strictEqual(unitsVerdict(recheck.additionsResolved, "recheck"), "pass", "Goes answers units with an addition: none of 30 fresh units resolved either")
    }).pipe(Effect.provide(stack)), timeoutFor(Math.max(6, Math.ceil(SAMPLES / 3))) + RECHECK_LIMIT)
})

/** Each served site's neighbours, with calendars of their own: the site must know none of their addresses. */
const NEIGHBOURS = [
  { collector: "borsele", code: "0664", name: "Goes" },
  { collector: "borsele", code: "0678", name: "Kapelle" },
  { collector: "goes", code: "0654", name: "Borsele" },
  { collector: "goes", code: "0678", name: "Kapelle" }
]

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: neighbours never reach a site", () => {
  it.live.each(NEIGHBOURS)("$name is not $collector's", ({ collector: collectorId, code }) =>
    Effect.gen(function*() {
      const collector = toCollector(entryOf(collectorId), yield* ICalendar)
      // Plain addresses only: each is in the register, so it reaches the site's result page, whose redirect must read as "not found".
      const sampled = (yield* LiveSample.randomAddresses({ code }, 8)).filter((s) => !s.hasSuffix).slice(0, 4)
      // Asked of the site's host through its latch (`latchOf`): stopped, unasked, once that host has stopped.
      const latch = latchOf(collectorId)
      const outcomes = yield* Effect.forEach(sampled, (s) =>
        latch.guard(Effect.orDie(Address.toQuery(s.input)).pipe(
          Effect.flatMap(collector.findAddresses),
          // Reduced to a tag first: a surprise success would otherwise print the address.
          Effect.map(() => "found"),
          Effect.catch((error) => Effect.succeed(error._tag === "CollectorUnavailable" ? LiveOutcome.failed(error) : String(error._tag)))
        )).pipe(Effect.tap(() => latch.halted() ? Effect.void : Effect.sleep("2 seconds"))))
      // A lookup that failed, a refusal included, is reported as failed, so the nightly summary files it by its kind.
      report({ code, stratum: "neighbour", collector: collectorId, failed: failedOf(outcomes) })
      assert.isAtLeast(outcomes.length, 3)
      assert.deepStrictEqual(Arr.dedupe(outcomes), ["AddressNotFound"])
    }).pipe(Effect.provide(Layer.merge(sdk, http))), 90_000)
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: each site's own answers", () => {
  it.live.each(served)("$collector: a number and a letter that do not exist are AddressNotFound; so is an addition", ({ collector: collectorId, municipality }) =>
    Effect.gen(function*() {
      const c = toCollector(entryOf(collectorId), yield* ICalendar)
      const sampled = yield* LiveSample.someAddress({ code: municipality.code })
      const latch = latchOf(collectorId)
      const outcomes = yield* Effect.forEach(
        [{ houseNumber: "99999" }, { houseNumber: sampled.input.houseNumber, houseLetter: "Z" }, { houseNumber: sampled.input.houseNumber, addition: "ZZ9" }],
        (input) =>
          latch.guard(Effect.orDie(Address.toQuery({ postCode: sampled.input.postCode, ...input })).pipe(
            Effect.flatMap(c.findAddresses),
            Effect.map(() => "found"),
            Effect.catch((e) => Effect.succeed(e._tag === "CollectorUnavailable" ? LiveOutcome.failed(e) : e._tag))
          )).pipe(Effect.tap(() => latch.halted() ? Effect.void : Effect.sleep("1 second")))
      )
      report({ code: municipality.code, stratum: "own answers", failed: failedOf(outcomes) })
      assert.deepStrictEqual(outcomes, ["AddressNotFound", "AddressNotFound", "AddressNotFound"])
    }).pipe(Effect.provide(Layer.merge(sdk, http))), 60_000)
})

// No request: a left-out municipality whose reason names a date is a reminder in the summary, and "due" the day after.
describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: left-out municipalities with a dated recheck", () => {
  it.live.each(RECHECKS)("$name: recheck from $from", (recheck) =>
    Effect.gen(function*() {
      const due = recheckDue(recheck.from, yield* PlainDate.today())
      PublicationWatch.remind({ watch: `${recheck.name} rechecked from ${recheck.from}`, code: recheck.code, due })
      assert.isFalse(due, `due since ${recheck.from}: ${recheck.then} (see .github/live-check.md)`)
    }))
})
