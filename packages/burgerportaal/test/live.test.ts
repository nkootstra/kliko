/**
 * Contract test against the real API: the proof behind the registry, and the
 * canary for upstream drift. Skipped unless `KLIKO_LIVE=1`; needs
 * `BURGERPORTAAL_API_KEY`. Skipped as a whole, live or not, while BurgerPortaal
 * is paused (`Registry.paused`): nothing is asked of it then, and a missing key
 * cannot fail the nightly run. An admission proves a municipality before it is
 * unpaused: `KLIKO_LIVE_ADMIT=1`, set by hand on a local run only, lifts that
 * skip for this file. It never reaches `collectors` in `src`, which stay paused,
 * and the nightly workflow never sets it (`pause.test.ts` checks both).
 *
 * Generic over the registry: for every municipality an entry serves or starts
 * in, it picks random addresses from PDOK at run time, and more among units
 * with a house letter, an addition, and both, and asks the full stack (PDOK
 * locator, the BurgerPortaal collectors) about them. Every sampled home's
 * calendar is compared with what 21south's own public portal shows for it
 * (`./oracle.ts`, sharing no code with the SDK), from the collector's first
 * day there. A unit Kliko cannot find is checked on the portal too: the portal
 * must not find it either. An admission adds its organisation's row to
 * `ORACLE_LABELS` (the portal's stream names, the oracle's own table) and to
 * `NEIGHBOURS` (required: at least one municipality it does not collect for,
 * whose addresses must be not found or placed elsewhere); nothing else here.
 *
 * Addresses, ids, tokens, session cookies and responses are never written
 * down or logged: only counts are, and the names of streams no rule covers.
 *
 * One anonymous account serves the whole run (the layer is built once). The
 * portal and the API are paced at about one request a second.
 *
 *   KLIKO_LIVE=1 BURGERPORTAAL_API_KEY=… bunx vitest run packages/burgerportaal/test/live.test.ts
 *   KLIKO_LIVE_SAMPLES=30 …                       # homes per municipality (units: a third of that per stratum)
 *   KLIKO_LIVE_REPORT=/tmp/burgerportaal.jsonl …  # counts per municipality, one JSON line each
 */
import { assert, describe, it, layer } from "@effect/vitest"
import { Address, Calendar, PickupType, PlainDate, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import { Pdok } from "@kliko/pdok"
import { LiveSample } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import * as Layer from "effect/Layer"
import { Burgerportaal, collectorsOf, Registry, toCollector } from "../src/index.ts"
import { missingNeighbours, type Neighbour, neighbourVerdict } from "./neighbours.ts"
import { OracleError, portalDays, slugOf } from "./oracle.ts"
import { pairUnknown } from "./pairing.ts"
import { admitted, liveRuns } from "./pause.ts"

/** The owner's pause, when BurgerPortaal is switched off in code (see `Registry.paused`). */
const PAUSED = Registry.paused !== null

const http = FetchHttpClient.layer
const sdk = Burgerportaal.layer.pipe(Layer.provide(http))

/**
 * The full stack, built once for the whole file: PDOK routes, the BurgerPortaal collectors answer. It is the
 * registry as admitted (`collectorsOf`), the collectors it serves once unpaused; it is never built while paused.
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
  | "elsewhere" // resolved at another collector
  | "missedPlain" // not found, no letter or addition; the portal does not find it either
  | "missedSuffix" // not found, with a letter or addition; the portal does not find it either
  | "portalFindsKlikoMisses" // not found by Kliko, but the portal shows a calendar for it
  | `failed:${string}` // anything else, by error tag or fixed wording, twice in a row
  | `flaky:${string}` // failed once, then answered: reported, not failing

/** Codes no rule maps, seen and accepted as "check with your collector". */
const KNOWN_UNMAPPED: ReadonlyArray<string> = [
  // RMN: shown as "Kerstboom" on its portal; no RMN page describes the code (see VERIFICATION.md, "RMN").
  "Kerstboom",
  // Groningen: small chemical waste, handed in at listed addresses (CVDR731221 art. 6.4), and Christmas
  // trees; no source says either is collected at the door (see VERIFICATION.md, "Gemeente Groningen").
  "KCA",
  "KERSTBOMEN"
]

/**
 * The portal's stream names as Kliko names them, per collector: the oracle's own table, not the
 * SDK's. Each admission adds its organisation's row from the portal's own names.
 */
const ORACLE_LABELS: Record<string, Record<string, string>> = {
  // RMN's portal shows its `Grof Groen` code as "Kerstboom" (one day a year); Kliko shows it under that label as
  // "check with your collector".
  rmn: { Restafval: "GREY", GFT: "GREEN", "Papier & Karton": "PAPER", PMD: "PACKAGES", Kerstboom: "Kerstboom" },
  // The portal's Afvalwijzer template for Utrecht (Fractie_V3 names).
  "gemeente-utrecht": {
    "Groente-, fruit- etensresten en tuinafval": "GREEN",
    "Papier en Karton": "PAPER",
    "Restafval": "GREY",
    "Kerstbomen": "TREE"
  },
  "gemeente-assen": { "Restafval": "GREY", "Groente, Fruit en Tuinafval": "GREEN", "Papier en karton": "PAPER", "PMD": "PACKAGES" },
  // Groningen's portal names; its residual-and-plastic bin is shown under that name, and chemical waste and
  // Christmas trees under their codes, as "check with your collector" (see VERIFICATION.md, "Gemeente Groningen").
  "gemeente-groningen": {
    "Restafval & Plastic": "Restafval & Plastic",
    "Groente-, fruit- en tuinafval": "GREEN",
    "Papier en karton": "PAPER",
    "Klein chemisch afval": "KCA",
    "Kerstbomen": "KERSTBOMEN"
  }
}

interface Tallies {
  readonly seen: Array<string>
  readonly fidelity: Array<string>
  /** For a home without next year's calendar: its streams and the month of its last day, nothing more. */
  readonly ending: Array<string>
  /** For each home the oracle found through the bare number's unit list: whether Kliko agreed with the portal. */
  readonly unitList: Array<boolean>
  /** For each unmapped code: the portal's streams on its days, with counts ("RESTHB≈Restafval (52/52 days)"). */
  readonly pairs: Array<string>
}

const EMPTY = "calendar: no days are listed for this address"

const classify = (target: Target, sampled: LiveSample.Sampled, tallies: Tallies) =>
  Effect.gen(function*() {
    const { collector: collectorId, slug } = target
    const calendar = yield* Calendar.Calendar
    const today = yield* PlainDate.today()
    // Compared from the collector's first day there, when it starts later.
    const from = target.firstDay !== undefined && target.firstDay > today ? PlainDate.PlainDate.make(target.firstDay) : today
    const labels = ORACLE_LABELS[collectorId] ?? {}
    const oracle = (input: LiveSample.Sampled["input"]) =>
      Effect.map(portalDays(slug, input, from), (c) => ({
        known: c.known,
        unknownBecause: c.unknownBecause,
        viaUnitList: c.viaUnitList,
        raw: c.days,
        days: c.days.map((d) => `${d.date}|${labels[d.label] ?? d.label}`)
      }))
    const unitList = (portal: { readonly viaUnitList: boolean }, agreed: boolean) => {
      if (portal.viaUnitList) tallies.unitList.push(agreed)
    }
    const resolved = yield* Effect.result(calendar.resolve(sampled.input))
    if (resolved._tag === "Failure") {
      const error = resolved.failure
      if (error._tag !== "AddressNotFound" && error._tag !== "AmbiguousAddress") return yield* Effect.fail(error)
      // Kliko says "not found": the portal must not show a calendar either.
      const portal = yield* oracle(sampled.input)
      if (portal.known) return "portalFindsKlikoMisses" satisfies Outcome
      return (sampled.hasSuffix ? "missedSuffix" : "missedPlain") satisfies Outcome
    }
    const at = resolved.success
    if (at.collector.id !== collectorId) return "elsewhere" satisfies Outcome
    const to = PlainDate.addDays(today, 400)
    const listed = yield* Effect.result(calendar.pickups(at, { from, to }))
    const portal = yield* oracle(sampled.input)
    if (!portal.known) {
      // Which path gave up, and whether the home is a unit: fixed words, never the address.
      return yield* new OracleError({
        what: `the portal does not know an address Kliko found (${portal.unknownBecause ?? "no reason"}, ${sampled.hasSuffix ? "unit" : "plain"})`
      })
    }
    if (listed._tag === "Failure") {
      const error = listed.failure
      // An address with no days at all is answered "unavailable" until the registry says it was proven.
      if (error._tag === "CollectorUnavailable" && error.detail === EMPTY) {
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
    // In December, next year must be published: a pickup after January. The rest of the year the
    // calendar must still run ahead (a pickup more than two weeks out).
    const reach = CoreTesting.reach(today, CoreTesting.windowAt(calendar.collectors, at))
    if (Arr.some(regular, (p) => p.date > reach)) return "nextYear" satisfies Outcome
    const last = Arr.reduce(regular, "", (max, p) => (p.date > max ? p.date : max))
    tallies.ending.push(`${Arr.dedupe(Arr.map(regular, (p) => PickupType.key(p.type))).join("+")} until ${last.slice(0, 7)}`)
    return "thisYearOnly" satisfies Outcome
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

/** Asks about `samples` random addresses in an area, one at a time; returns counts only. */
const sample = (target: Target, area: LiveSample.Area, samples: number) =>
  Effect.gen(function*() {
    const tallies: Tallies = { seen: [], fidelity: [], ending: [], unitList: [], pairs: [] }
    const sampled = yield* LiveSample.randomAddresses(area, samples)
    const outcomes = yield* Effect.forEach(sampled, (s) =>
      CoreTesting.retryFailedOnce(classify(target, s, tallies)).pipe(Effect.tap(() => Effect.sleep("2 seconds"))))
    return {
      tried: outcomes.length,
      withSuffix: Arr.filter(sampled, (x) => x.hasSuffix).length,
      nextYear: count(outcomes, "nextYear"),
      thisYearOnly: count(outcomes, "thisYearOnly"),
      thisYearOnlyEnding: tallies.ending,
      seasonalOnly: count(outcomes, "seasonalOnly"),
      emptyOnBoth: count(outcomes, "emptyOnBoth"),
      emptyInKlikoOnly: count(outcomes, "emptyInKlikoOnly"),
      elsewhere: count(outcomes, "elsewhere"),
      missedPlain: count(outcomes, "missedPlain"),
      missedSuffix: count(outcomes, "missedSuffix"),
      portalFindsKlikoMisses: count(outcomes, "portalFindsKlikoMisses"),
      failed: Arr.filter(outcomes, (o) => o.startsWith("failed:")),
      flaky: Arr.filter(outcomes, (o) => o.startsWith("flaky:")),
      unknownTypes: Arr.dedupe(tallies.seen),
      unknownPairs: Arr.dedupe(tallies.pairs),
      sameDaysAsPortal: Arr.filter(tallies.fidelity, (f) => f === "same").length,
      differentDays: Arr.filter(tallies.fidelity, (f) => f !== "same"),
      /** Homes the oracle found through the bare number's unit list, and of those, the ones where Kliko agreed (no days on both counts). */
      unitFallback: tallies.unitList.length,
      unitFallbackSame: Arr.filter(tallies.unitList, (agreed) => agreed).length
    }
  })

/** Per address: about four API requests and eight to the portal, a second apart at least. */
const timeoutFor = (samples: number) => 120_000 + samples * 45_000
/** `KLIKO_LIVE_SAMPLES` homes per municipality (6 nightly, 30 to admit), and a third of that per unit stratum. */
const SAMPLES = Number(process.env["KLIKO_LIVE_SAMPLES"] ?? "4")
const UNIT_SAMPLES = Math.ceil(SAMPLES / 3)

/** Counts only: one JSON line per municipality and stratum, for VERIFICATION.md and the nightly summary. */
const report = (line: Record<string, unknown>) => LiveSample.report({ entry: "burgerportaal", ...line })

type Tally = Effect.Success<ReturnType<typeof sample>>

/** What every stratum must show: nothing failed, the portal's days exactly, nothing the portal finds and Kliko misses. */
const faithful = (tally: Tally) => {
  assert.deepStrictEqual(tally.failed, [], "no lookup failed")
  assert.deepStrictEqual(tally.differentDays, [], "Kliko shows exactly the days and streams the portal shows")
  assert.strictEqual(tally.portalFindsKlikoMisses, 0, "no address the portal finds is 'not found' in Kliko")
  assert.strictEqual(tally.emptyInKlikoOnly, 0, "every home with no days in Kliko has none on the portal either")
  assert.strictEqual(tally.elsewhere, 0, "no address resolves at another collector")
  assert.strictEqual(tally.thisYearOnly, 0, "no address has pickups this year but none next year")
  // An unmapped code is "check with your collector": a new one must be looked at, not passed quietly.
  assert.deepStrictEqual(Arr.difference(tally.unknownTypes, KNOWN_UNMAPPED), [], "every code BurgerPortaal dates is mapped or known")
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
  "gemeente-groningen": [{ code: "1969", name: "Westerkwartier" }, { code: "1730", name: "Tynaarlo" }]
}
/** Each serving organisation's neighbours, once per organisation however many municipalities it serves. */
const neighbours = Arr.flatMap(
  Arr.dedupe(Arr.map(served, (s) => s.collector)),
  (collector) => Arr.map(NEIGHBOURS[collector] ?? [], (n) => ({ collector, ...n }))
)

describe.runIf(PAUSED && !admitted(process.env))("while BurgerPortaal is paused", () => {
  it("skips the whole live block, live or not, unless a local admission sets KLIKO_LIVE_ADMIT=1: nothing is asked of BurgerPortaal, and no key is needed", () => {
    assert.isNotNull(Registry.paused, "the owner's pause is recorded in Registry.paused")
  })
})

describe.runIf(liveRuns(process.env, PAUSED))("live", () => {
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
        const tally = yield* sample(target, { code: municipality.code }, SAMPLES)
        report({ code: municipality.code, ...tally })
        faithful(tally)
        assert.isAbove(tally.nextYear, 0, "random addresses here resolve with next year's pickups")
      }), timeoutFor(SAMPLES))

    it.effect.each(Arr.flatMap(served, (s) => Arr.map(STRATA, (stratum) => ({ ...s, stratum }))))(
      "$collector: $municipality.name, $stratum.name",
      ({ stratum, ...target }, ctx) =>
        Effect.gen(function*() {
          const { municipality } = target
          const area = { code: municipality.code, filter: stratum.filter }
          // A stratum with fewer addresses than a sample is skipped, never sampled with repeats: the test is marked
          // skipped (never a pass), and its count goes to the report, which the nightly summary lists apart.
          const holds = yield* LiveSample.available(area)
          if (LiveSample.tooFew(holds, UNIT_SAMPLES)) {
            report({ code: municipality.code, stratum: stratum.name, skipped: "too few addresses with a postcode", available: holds })
            return yield* Effect.sync(() => ctx.skip(`too few addresses with a postcode (${holds})`))
          }
          const tally = yield* sample(target, area, UNIT_SAMPLES)
          report({ code: municipality.code, stratum: stratum.name, ...tally })
          faithful(tally)
        }),
      timeoutFor(UNIT_SAMPLES)
    )

    it.effect.each(neighbours)("$collector: $name is not its own", ({ collector: id, code }) =>
      Effect.gen(function*() {
        const entry = Registry.entries.find((e) => e.id === id)
        if (entry === undefined) return assert.fail("no such entry")
        const collector = toCollector(entry, yield* Burgerportaal)
        const outcomes = yield* Effect.forEach(Arr.makeBy(4, () => code), (c) =>
          LiveSample.someAddress({ code: c }).pipe(
            Effect.flatMap((s) => Effect.orDie(Address.toQuery(s.input))),
            Effect.flatMap(collector.findAddresses),
            // Reduced to a tag first: a surprise success would otherwise print the address.
            Effect.map(() => "found"),
            // Not found, or placed in a municipality this collector does not serve: both refuse the neighbour.
            Effect.catch((error) => Effect.succeed(neighbourVerdict(error))),
            Effect.tap(() => Effect.sleep("2 seconds"))
          ))
        report({ code, stratum: "neighbour", refused: Arr.filter(outcomes, (o) => o === "refused").length, tried: outcomes.length })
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
            Effect.flatMap(collector.findAddresses),
            Effect.map(() => "found"),
            Effect.catch((e) => Effect.succeed(e._tag)),
            Effect.tap(() => Effect.sleep("1 second"))
          ))
        assert.deepStrictEqual(outcomes, ["AddressNotFound", "AddressNotFound"])
      }), 30_000)
  })
})
