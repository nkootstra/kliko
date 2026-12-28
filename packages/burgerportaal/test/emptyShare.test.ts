/**
 * The bound on homes with no days (`emptyShare.ts`), offline: a binomial bound per cell and per collector and stratum,
 * at each recorded admission share plus its margin, the night's false reds under 1 in 100, and none wherever nothing
 * is recorded.
 */
import { assert, describe, it } from "@effect/vitest"
import { readFileSync } from "node:fs"
import { Registry } from "../src/index.ts"
import {
  above,
  ADDITION,
  ALPHA,
  binomial,
  BOTH,
  cellVerdict,
  cellWithin,
  checksOf,
  convolve,
  EMPTY_ACCEPTED,
  emptyAllowed,
  isRecorded,
  isUnproven,
  LETTER,
  MARGIN_PER_30,
  NIGHT_FALSE_RED,
  nightAllowed,
  NIGHTLY_TEETH,
  RANDOM,
  type Row,
  type Share,
  type Table,
  unitSamples,
  UNPROVEN
} from "./emptyShare.ts"

const allowed = (collector: string, code: string, stratum: string, tried: number) =>
  emptyAllowed(EMPTY_ACCEPTED, collector, code, stratum, tried)

/** The nightly check's sample: `KLIKO_LIVE_SAMPLES=6` random homes, and a third of that (2) per unit stratum. */
const NIGHTLY = { random: 6, unit: unitSamples(6) }
const triedOf = (stratum: string) => (stratum === RANDOM ? NIGHTLY.random : NIGHTLY.unit)
const shareOf = (recorded: Share) => recorded.empty / recorded.of

type CellAllowed = (collector: string, municipality: string, stratum: string, tried: number) => number
type GroupAllowed = (collector: string, stratum: string, rows: ReadonlyArray<Row>) => number

/** Every municipality and stratum the nightly samples: each organisation's served and starting municipalities. */
const STRATA = [RANDOM, LETTER, ADDITION, BOTH] as const
const sampled = Registry.entries.flatMap((entry) =>
  [...new Set([...entry.served.map((m) => m.code), ...entry.starts.map((s) => s.municipality.code)])].flatMap((municipality) =>
    STRATA.map((stratum) => ({ collector: entry.id, municipality, stratum }))))

/**
 * A healthy night's chance of going red (every home empty at exactly its recorded share), at the nightly sample, over
 * every municipality and stratum the nightly samples (the registry, not the table): from each check it asserts, its
 * own chance of exceeding what it allows, summed (a bound that holds whatever the checks share) and as if independent.
 * A cell accepted unproven is never asserted or summed; a sampled cell neither recorded nor accepted unproven is
 * returned as unaccounted. Every cell is asserted, at every size (the owner's decision of 18 December 2026).
 */
const falseRed = (table: Table, cellAllowed: CellAllowed, groupAllowed?: GroupAllowed) => {
  const unaccounted = sampled.filter(({ collector, municipality, stratum }) =>
    !isRecorded(table, collector, municipality, stratum) && !isUnproven(table, collector, municipality, stratum))
  const cells = sampled.flatMap(({ collector, municipality, stratum }) => {
    const recorded = table[collector]?.[municipality]?.[stratum]
    return recorded === undefined || recorded === UNPROVEN ? [] : [{ collector, municipality, stratum, share: shareOf(recorded) }]
  })
  const perCell = cells
    .map(({ collector, municipality, stratum, share }) =>
      above(binomial(triedOf(stratum), share), cellAllowed(collector, municipality, stratum, triedOf(stratum))))
  const groups = cells.filter((c, i) => cells.findIndex((d) => d.collector === c.collector && d.stratum === c.stratum) === i)
  const perGroup = groupAllowed === undefined ? [] : groups.map(({ collector, stratum }) => {
    const members = cells.filter((c) => c.collector === collector && c.stratum === stratum)
    const dist = members.reduce<ReadonlyArray<number>>((d, c) => convolve(d, binomial(triedOf(stratum), c.share)), [1])
    const rows = members.map((c) => ({ municipality: c.municipality, tried: triedOf(stratum) }))
    return above(dist, groupAllowed(collector, stratum, rows))
  })
  const all = [...perCell, ...perGroup]
  return {
    unaccounted: unaccounted.map((c) => `${c.collector} ${c.municipality} ${c.stratum}`),
    sum: all.reduce((x, y) => x + y, 0),
    independent: 1 - all.reduce((x, q) => x * (1 - q), 1)
  }
}

const current = (table: Table) =>
  falseRed(
    table,
    (c, m, s, n) => emptyAllowed(table, c, m, s, n),
    (c, s, rows) => nightAllowed(table, c, s, rows)
  )

/** The bound before this one (005e44e): the share plus 3 homes in 30, per 30 rounded up, scaled and rounded up again. */
const perThirty: CellAllowed = (collector, municipality, stratum, tried) => {
  const recorded = EMPTY_ACCEPTED[collector]?.[municipality]?.[stratum as typeof RANDOM]
  if (recorded === undefined || recorded === UNPROVEN) return 0
  return Math.ceil((tried * Math.min(30, Math.ceil((30 * recorded.empty) / recorded.of) + 3)) / 30)
}

describe("empty-share bound", () => {
  it("states a margin of 3 homes in 30, and a night's false reds of at most 1 in 100", () => {
    assert.strictEqual(MARGIN_PER_30, 3)
    assert.strictEqual(NIGHT_FALSE_RED, 0.01)
  })

  it("spreads the night's 1 in 100 over every cell and every collector and stratum the table records", () => {
    const { cells, groups } = checksOf(EMPTY_ACCEPTED)
    assert.strictEqual(cells.length, 72)
    assert.strictEqual(groups.length, 25)
    assert.closeTo(ALPHA, 0.01 / 97, 1e-12)
  })

  it("keeps a healthy night's chance of going red under 1 in 100, at the nightly sample", () => {
    const { independent, sum, unaccounted } = current(EMPTY_ACCEPTED)
    assert.deepStrictEqual(unaccounted, [], "every sampled municipality and stratum is recorded or accepted unproven")
    assert.isBelow(sum, NIGHT_FALSE_RED, `the night's false reds: ${sum}`)
    assert.isAtMost(independent, sum + 1e-12)
  })

  it("the guard sees what the per-30 bound did: a healthy night red most of the time", () => {
    const { independent } = falseRed(EMPTY_ACCEPTED, perThirty)
    assert.isAbove(independent, 0.8, `the per-30 bound's false reds: ${independent}`)
  })

  it("allows the fewest empty homes exceeded with a chance of at most ALPHA, per cell", () => {
    // Albrandswaard's random homes: 6 of 30 in the run the owner accepted, so a share of 0.3 with the margin.
    const albrandswaard = binomial(30, 6 / 30 + 0.1)
    const k = allowed("bar-afvalbeheer", "0613", RANDOM, 30)
    assert.isAtMost(above(albrandswaard, k), ALPHA)
    assert.isAbove(above(albrandswaard, k - 1), ALPHA)
    assert.strictEqual(k, 19)
    // Goirle's random homes: none recorded, so the margin alone.
    assert.strictEqual(allowed("bat", "0785", RANDOM, 6), 4)
    assert.strictEqual(allowed("bat", "0785", RANDOM, 30), 10)
    // Every unit empty in the admission: never more than every unit.
    assert.strictEqual(allowed("bar-afvalbeheer", "0597", ADDITION, 10), 10)
    // Nijkerk's placeholder: 3 of 10 units with an addition.
    assert.strictEqual(allowed("gemeente-nijkerk", "0267", ADDITION, 2), 2)
  })

  it("samples the live test's unit strata at a third of KLIKO_LIVE_SAMPLES: 2 nightly, 10 to admit", () => {
    assert.strictEqual(unitSamples(6), 2)
    assert.strictEqual(unitSamples(30), 10)
  })

  it("asserts every cell at every size: nightly, the nine low-share municipalities' random homes have teeth", () => {
    const teeth = Object.entries(EMPTY_ACCEPTED).flatMap(([collector, municipalities]) =>
      Object.keys(municipalities).flatMap((municipality) =>
        STRATA.filter((stratum) => isRecorded(EMPTY_ACCEPTED, collector, municipality, stratum))
          .filter((stratum) => allowed(collector, municipality, stratum, triedOf(stratum)) < triedOf(stratum))
          .map((stratum) => `${collector} ${municipality} ${stratum}`)))
    assert.deepStrictEqual(teeth, NIGHTLY_TEETH.map((cell) => `${cell} ${RANDOM}`))
  })

  it("fails a night with every random home empty in one of the nine, and passes it one fewer where 5 are allowed", () => {
    for (const cell of NIGHTLY_TEETH) {
      const [collector = "", municipality = ""] = cell.split(" ")
      assert.isFalse(cellWithin(EMPTY_ACCEPTED, collector, municipality, RANDOM, 6, 6), `${cell}: 6 of 6 empty`)
      assert.isTrue(cellWithin(EMPTY_ACCEPTED, collector, municipality, RANDOM, 6, 4), `${cell}: 4 of 6 empty is allowed`)
    }
    // Moerdijk: 0 of 120 empty at admission, 4 of 6 allowed tonight.
    assert.isFalse(cellWithin(EMPTY_ACCEPTED, "gemeente-breda", "1709", RANDOM, 6, 5))
    // Outside the nine, a cell has no teeth tonight; a cell accepted unproven is never judged.
    assert.isTrue(cellWithin(EMPTY_ACCEPTED, "gemeente-breda", "0758", RANDOM, 6, 6))
    assert.isTrue(cellWithin(EMPTY_ACCEPTED, "rmn", "0353", ADDITION, 2, 2))
    // Nothing recorded allows none, at any size.
    assert.isFalse(cellWithin(EMPTY_ACCEPTED, "rmn", "0344", RANDOM, 6, 1))
  })

  it("allows exactly 5 of 6 at Baarn, Zeist and Altena, and 4 of 6 at the other six", () => {
    const five = ["rmn 0308", "rmn 0355", "gemeente-breda 1959"]
    for (const cell of NIGHTLY_TEETH) {
      const [collector = "", municipality = ""] = cell.split(" ")
      const most = five.includes(cell) ? 5 : 4
      assert.strictEqual(allowed(collector, municipality, RANDOM, 6), most, cell)
      assert.isUndefined(cellVerdict(EMPTY_ACCEPTED, collector, municipality, RANDOM, { tried: 6, empty: most }), `${cell}: ${most} of 6`)
      assert.strictEqual(
        cellVerdict(EMPTY_ACCEPTED, collector, municipality, RANDOM, { tried: 6, empty: most + 1 }),
        `at most ${most} of 6 homes here have no days (${RANDOM}): ${most + 1}`,
        `${cell}: ${most + 1} of 6`
      )
    }
  })

  it("decides the live test's cell check at 6 homes: the verdict is the whole decision, and withinEmpty only asserts it", () => {
    // Moerdijk tonight, every random home empty: a failure at the nightly sample, not reported only.
    assert.isDefined(cellVerdict(EMPTY_ACCEPTED, "gemeente-breda", "1709", RANDOM, { tried: 6, empty: 6 }))
    assert.isUndefined(cellVerdict(EMPTY_ACCEPTED, "rmn", "0353", ADDITION, { tried: 2, empty: 2 }), "unproven: reported only")
    // The live block can't run offline: pin its wiring, so a gate on the sample size cannot come back unseen.
    const source = readFileSync(new URL("./live.test.ts", import.meta.url), "utf8")
    const body = /const withinEmpty = \(target: Target, stratum: string, tally: Tally\) => \{\n([\s\S]*?)\n\}/.exec(source)?.[1] ?? ""
    assert.deepStrictEqual(body.split("\n").map((line) => line.trim()), [
      "const verdict = cellVerdict(EMPTY_ACCEPTED, target.collector, target.municipality.code, stratum, { tried: tally.tried, empty: tally.emptyOnBoth + tally.emptyUnreadable })",
      "assert.isUndefined(verdict, verdict)"
    ])
    assert.include(source, "        withinEmpty(target, RANDOM, tally)\n", "the random homes' test calls it unconditionally")
    assert.include(source, "          withinEmpty(target, stratum.name, tally)\n", "each stratum's test calls it unconditionally")
  })

  it("keeps a healthy night under 7.4 in 10,000 with every cell asserted, at every share plus its margin", () => {
    const atUpper = falseRed(
      Object.fromEntries(Object.entries(EMPTY_ACCEPTED).map(([c, ms]) => [c, Object.fromEntries(Object.entries(ms).map(([m, st]) => [m, Object.fromEntries(Object.entries(st).map(([k, r]) => [k, r === UNPROVEN || r === undefined ? r : { empty: Math.min(r.of, r.empty + (MARGIN_PER_30 / 30) * r.of), of: r.of }]))]))])),
      (c, m, s, n) => emptyAllowed(EMPTY_ACCEPTED, c, m, s, n),
      (c, s, rows) => nightAllowed(EMPTY_ACCEPTED, c, s, rows)
    )
    assert.isBelow(atUpper.independent, 7.5e-4)
    assert.isBelow(atUpper.sum, NIGHT_FALSE_RED)
  })

  it("does not see one municipality with every home empty at the nightly sample, at any collector, others at none", () => {
    for (const [collector, municipalities] of Object.entries(EMPTY_ACCEPTED)) {
      const codes = Object.keys(municipalities).filter((m) => isRecorded(EMPTY_ACCEPTED, collector, m, RANDOM))
      const rows = codes.map((municipality) => ({ municipality, tried: NIGHTLY.random }))
      if (rows.length === 0) continue
      // The documented blind spot: one municipality's 6 random homes, all empty, with every other at none.
      assert.isAtLeast(nightAllowed(EMPTY_ACCEPTED, collector, RANDOM, rows), NIGHTLY.random, collector)
    }
  })

  it("fails the night's sum when every random home of RMN, BAT, Breda or BAR-Afvalbeheer is empty, at the nightly sample", () => {
    for (const collector of ["rmn", "bat", "gemeente-breda", "bar-afvalbeheer"]) {
      const rows = Object.keys(EMPTY_ACCEPTED[collector] ?? {}).map((municipality) => ({ municipality, tried: NIGHTLY.random }))
      const tried = rows.length * NIGHTLY.random
      assert.isBelow(nightAllowed(EMPTY_ACCEPTED, collector, RANDOM, rows), tried, collector)
    }
  })

  it("is blind for Assen at the nightly sample: one municipality allows all of its 6 random homes and 2 units empty", () => {
    const assen = (stratum: string, tried: number) => nightAllowed(EMPTY_ACCEPTED, "gemeente-assen", stratum, [{ municipality: "0106", tried }])
    assert.strictEqual(assen(RANDOM, NIGHTLY.random), NIGHTLY.random)
    assert.strictEqual(assen(LETTER, NIGHTLY.unit), NIGHTLY.unit)
    // At an admission's sample it is not: 30 random homes empty fail.
    assert.isBelow(assen(RANDOM, 30), 30)
  })

  it("is blind for Leiden at the nightly sample, the price of the share the owner accepted; an unlisted neighbour still allows none", () => {
    const leiden = (stratum: string, tried: number) => nightAllowed(EMPTY_ACCEPTED, "gemeente-leiden", stratum, [{ municipality: "0546", tried }])
    assert.strictEqual(leiden(RANDOM, NIGHTLY.random), NIGHTLY.random)
    for (const stratum of [LETTER, ADDITION, BOTH]) assert.strictEqual(leiden(stratum, NIGHTLY.unit), NIGHTLY.unit)
    assert.strictEqual(allowed("gemeente-leiden", "0547", RANDOM, 6), 0)
  })

  it("marks IJsselstein's units with an addition accepted unproven: reported only, not \"none allowed\"", () => {
    assert.isTrue(isUnproven(EMPTY_ACCEPTED, "rmn", "0353", ADDITION))
    assert.isFalse(isRecorded(EMPTY_ACCEPTED, "rmn", "0353", ADDITION))
    assert.isFalse(isUnproven(EMPTY_ACCEPTED, "rmn", "0344", ADDITION))
    assert.isFalse(isUnproven(EMPTY_ACCEPTED, "rmn", "0353", RANDOM))
  })

  it("sums a collector's stratum over its municipalities tonight", () => {
    const rmnRandom = ["0308", "0312", "0353", "0356", "0342", "0355", "0321"].map((municipality) => ({ municipality, tried: 6 }))
    assert.strictEqual(nightAllowed(EMPTY_ACCEPTED, "rmn", RANDOM, rmnRandom), 20)
    // A municipality with nothing recorded adds none.
    assert.strictEqual(nightAllowed(EMPTY_ACCEPTED, "rmn", RANDOM, [...rmnRandom, { municipality: "0344", tried: 6 }]), 20)
    assert.strictEqual(nightAllowed(EMPTY_ACCEPTED, "gemeente-utrecht", RANDOM, [{ municipality: "0344", tried: 6 }]), 0)
  })

  it("allows none where nothing is recorded: another collector, municipality or stratum", () => {
    assert.strictEqual(allowed("gemeente-utrecht", "0344", RANDOM, 30), 0)
    assert.strictEqual(allowed("rmn", "0344", RANDOM, 30), 0)
    assert.strictEqual(allowed("gemeente-nijkerk", "0267", RANDOM, 30), 0)
    assert.strictEqual(allowed("gemeente-nijkerk", "0267", BOTH, 10), 0)
    assert.strictEqual(allowed("gemeente-nijkerk", "0267", LETTER, 10), 0)
    assert.isFalse(isRecorded(EMPTY_ACCEPTED, "gemeente-utrecht", "0344", RANDOM))
    assert.isTrue(isRecorded(EMPTY_ACCEPTED, "bat", "0785", RANDOM))
  })

  it("records a share for every municipality each organisation serves, in every stratum its admission ran", () => {
    for (const entry of Registry.entries) {
      for (const m of entry.served) {
        assert.isDefined(EMPTY_ACCEPTED[entry.id]?.[m.code]?.[RANDOM], `${entry.id} ${m.code}`)
      }
    }
  })
})
