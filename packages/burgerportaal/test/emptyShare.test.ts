/**
 * The bound on homes with no days (`emptyShare.ts`), offline: a binomial bound per cell and per collector and stratum,
 * at each recorded admission share plus its margin, the night's false reds under 1 in 100, and none wherever nothing
 * is recorded.
 */
import { assert, describe, it } from "@effect/vitest"
import { Registry } from "../src/index.ts"
import {
  above,
  ADDITION,
  ALPHA,
  ASSERT_CELL_FROM,
  binomial,
  BOTH,
  checksOf,
  convolve,
  EMPTY_ACCEPTED,
  emptyAllowed,
  isRecorded,
  LETTER,
  MARGIN_PER_30,
  NIGHT_FALSE_RED,
  nightAllowed,
  RANDOM,
  type Row,
  type Share,
  type Table
} from "./emptyShare.ts"

const allowed = (collector: string, code: string, stratum: string, tried: number) =>
  emptyAllowed(EMPTY_ACCEPTED, collector, code, stratum, tried)

/** The nightly check's sample: `KLIKO_LIVE_SAMPLES=6` random homes, and a third of that (2) per unit stratum. */
const NIGHTLY = { random: 6, unit: 2 }
const triedOf = (stratum: string) => (stratum === RANDOM ? NIGHTLY.random : NIGHTLY.unit)
const shareOf = (recorded: Share) => recorded.empty / recorded.of

type CellAllowed = (collector: string, municipality: string, stratum: string, tried: number) => number
type GroupAllowed = (collector: string, stratum: string, rows: ReadonlyArray<Row>) => number

/**
 * A healthy night's chance of going red (every home empty at exactly its recorded share), at the nightly sample, from
 * every cell's and every collector and stratum's own chance of exceeding what it allows: their sum (a bound that holds
 * whatever the checks share) and the chance if they were independent.
 */
const falseRed = (table: Table, cellAllowed: CellAllowed, groupAllowed?: GroupAllowed) => {
  const { cells, groups } = checksOf(table)
  const perCell = cells.map(({ collector, municipality, stratum, recorded }) =>
    above(binomial(triedOf(stratum), shareOf(recorded)), cellAllowed(collector, municipality, stratum, triedOf(stratum))))
  const perGroup = groupAllowed === undefined ? [] : groups.map(({ collector, stratum }) => {
    const members = cells.filter((c) => c.collector === collector && c.stratum === stratum)
    const dist = members.reduce<ReadonlyArray<number>>(
      (d, c) => convolve(d, binomial(triedOf(stratum), shareOf(c.recorded))),
      [1]
    )
    const rows = members.map((c) => ({ municipality: c.municipality, tried: triedOf(stratum) }))
    return above(dist, groupAllowed(collector, stratum, rows))
  })
  const all = [...perCell, ...perGroup]
  return { sum: all.reduce((a, b) => a + b, 0), independent: 1 - all.reduce((a, p) => a * (1 - p), 1) }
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
  if (recorded === undefined) return 0
  return Math.ceil((tried * Math.min(30, Math.ceil((30 * recorded.empty) / recorded.of) + 3)) / 30)
}

describe("empty-share bound", () => {
  it("states a margin of 3 homes in 30, and a night's false reds of at most 1 in 100", () => {
    assert.strictEqual(MARGIN_PER_30, 3)
    assert.strictEqual(NIGHT_FALSE_RED, 0.01)
  })

  it("spreads the night's 1 in 100 over every cell and every collector and stratum the table records", () => {
    const { cells, groups } = checksOf(EMPTY_ACCEPTED)
    assert.strictEqual(cells.length, 68)
    assert.strictEqual(groups.length, 21)
    assert.closeTo(ALPHA, 0.01 / 89, 1e-12)
  })

  it("keeps a healthy night's chance of going red under 1 in 100, at the nightly sample", () => {
    const { independent, sum } = current(EMPTY_ACCEPTED)
    assert.isBelow(sum, NIGHT_FALSE_RED, `the night's false reds: ${sum}`)
    assert.isAtMost(independent, sum)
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

  it("asserts a cell's own bound from 30 homes only: an admission run or a recheck", () => {
    assert.strictEqual(ASSERT_CELL_FROM, 30)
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
    // IJsselstein's units with an addition were skipped in RMN's admission.
    assert.strictEqual(allowed("rmn", "0353", ADDITION, 10), 0)
    assert.strictEqual(allowed("gemeente-nijkerk", "0267", RANDOM, 30), 0)
    assert.strictEqual(allowed("gemeente-nijkerk", "0267", BOTH, 10), 0)
    assert.strictEqual(allowed("gemeente-nijkerk", "0267", LETTER, 10), 0)
    assert.isFalse(isRecorded(EMPTY_ACCEPTED, "rmn", "0353", ADDITION))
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
