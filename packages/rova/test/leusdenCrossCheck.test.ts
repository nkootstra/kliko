/**
 * The Leusden cross-check's comparison, offline: MijnAfvalwijzer's October to December 2026 types against ROVA's 2027
 * days, per home, and the verdict over the homes (`leusdenCrossCheck.ts`).
 */
import { assert, describe, it } from "@effect/vitest"
import * as Arr from "effect/Array"
import { type AtRova, compare, type Days, type Home, MIN_BASELINE, tally, verdict } from "./leusdenCrossCheck.ts"

const days = (key: string, ...dates: ReadonlyArray<string>): Days => ({ key, unverified: false, dates })
const known = (...list: ReadonlyArray<Days>): AtRova => ({ kind: "known", days: list })

/** A home with rest, GFT, paper and PMD at MijnAfvalwijzer late in 2026. */
const late2026: ReadonlyArray<Days> = [
  days("GREY", "2026-11-06", "2026-12-04"),
  days("GREEN", "2026-12-07", "2026-12-21"),
  days("PAPER", "2026-12-16"),
  days("PACKAGES", "2026-12-11")
]
const all2027 = known(
  days("GREY", "2027-01-08"),
  days("GREEN", "2027-01-04"),
  days("PAPER", "2027-01-13"),
  days("PACKAGES", "2027-01-15")
)

describe("compare", () => {
  it("a home with every late-2026 type at ROVA in 2027 is complete", () =>
    assert.deepStrictEqual(compare(late2026, all2027, 2027), { outcome: "complete", lost: [], earliest: "2026-11-06" }))

  it("a home ROVA knows without a 2027 day is empty at ROVA, every baseline type lost", () =>
    assert.deepStrictEqual(compare(late2026, known(), 2027), {
      outcome: "emptyAtRova",
      lost: ["GREY", "GREEN", "PAPER", "PACKAGES"],
      earliest: "2026-11-06"
    }))

  it("ROVA's 2026 days do not count for 2027", () =>
    assert.strictEqual(compare(late2026, known(days("GREY", "2026-12-30")), 2027).outcome, "emptyAtRova"))

  it("a home that keeps some types loses the others", () =>
    assert.deepStrictEqual(
      compare(late2026, known(days("GREY", "2027-01-08"), days("GREEN", "2027-01-04")), 2027),
      { outcome: "loseType", lost: ["PAPER", "PACKAGES"], earliest: "2026-11-06" }
    ))

  it("only regular, mapped types in October to December 2026 make the baseline", () => {
    const outside = [days("GREY", "2026-09-25"), days("TREE", "2026-12-28"), { key: "UNKNOWN", unverified: true, dates: ["2026-12-01"] }]
    assert.strictEqual(compare(outside, known(), 2027).outcome, "noBaseline")
    // A Christmas-tree round at ROVA is not a 2027 collection either.
    assert.strictEqual(compare(late2026, known(days("TREE", "2027-01-09")), 2027).outcome, "emptyAtRova")
  })

  it("a page that shows no regular day before 1 December is a short baseline, never compared", () => {
    const lastDays = [days("GREY", "2026-12-30"), days("GREEN", "2026-12-31")]
    assert.deepStrictEqual(compare(lastDays, known(), 2027), { outcome: "shortBaseline", lost: [], earliest: "2026-12-30" })
  })

  it("a home ROVA does not know, or places elsewhere, is its own outcome", () => {
    assert.strictEqual(compare(late2026, { kind: "unknown" }, 2027).outcome, "unknownAtRova")
    assert.strictEqual(compare(late2026, { kind: "elsewhere" }, 2027).outcome, "elsewhereAtRova")
  })
})

describe("verdict", () => {
  const complete = (n: number): ReadonlyArray<Home> => Arr.makeBy(n, () => compare(late2026, all2027, 2027))

  it(`passes ${MIN_BASELINE} homes with every type at ROVA`, () => assert.strictEqual(verdict(tally(complete(MIN_BASELINE))), "pass"))

  it("fails with no 2026 baseline, however many homes were drawn", () => {
    const t = tally(Arr.makeBy(90, () => compare([], all2027, 2027)))
    assert.strictEqual(t.baseline, 0)
    assert.strictEqual(verdict(t), "noBaseline")
    assert.strictEqual(verdict(tally(complete(MIN_BASELINE - 1))), "noBaseline")
  })

  it("fails on 30 homes complete at ROVA whose pages show only 30 and 31 December", () => {
    // The reviewer's example: a trimmed page hides the monthly types whose last 2026 pickup has passed.
    const trimmed = [days("GREY", "2026-12-31"), days("GREEN", "2026-12-30")]
    const t = tally(Arr.makeBy(MIN_BASELINE, () => compare(trimmed, all2027, 2027)))
    assert.deepStrictEqual([t.baseline, t.dropped, t.reachBeforeDecember, t.earliest], [0, MIN_BASELINE, 0, "2026-12-30"])
    assert.strictEqual(verdict(t), "noBaseline")
  })

  it("fails as no baseline when no page reaches back before 1 December, even with 30 compared homes", () => {
    const t = tally(complete(MIN_BASELINE))
    assert.strictEqual(verdict({ ...t, reachBeforeDecember: 0 }), "noBaseline")
  })

  it("fails on one home empty at ROVA, and counts the types lost per home", () => {
    const homes = [
      ...complete(MIN_BASELINE),
      compare(late2026, known(), 2027),
      compare(late2026, known(days("GREY", "2027-01-08")), 2027),
      { miss: "notAtMaw" as const },
      { miss: "repeat" as const },
      compare([days("GREY", "2026-12-31")], all2027, 2027),
      compare([days("GREY", "2026-09-04")], all2027, 2027)
    ]
    const t = tally(homes)
    assert.strictEqual(verdict(t), "gaps")
    assert.deepStrictEqual(t, {
      drawn: MIN_BASELINE + 6,
      baseline: MIN_BASELINE + 2,
      dropped: 2,
      reachBeforeDecember: MIN_BASELINE + 3,
      earliest: "2026-09-04",
      outcomes: { complete: MIN_BASELINE, emptyAtRova: 1, loseType: 1, notAtMaw: 1, repeat: 1, shortBaseline: 1, noBaseline: 1 },
      lostTypes: { GREY: 1, GREEN: 2, PAPER: 2, PACKAGES: 2 },
      lostPerHome: { "0": MIN_BASELINE, "3": 1, "4": 1 }
    })
  })

  it("fails on a single home known at ROVA without a 2027 day", () =>
    assert.strictEqual(verdict(tally([...complete(MIN_BASELINE), compare(late2026, known(), 2027)])), "gaps"))

  it("fails on a single home that lost one type", () =>
    assert.strictEqual(
      verdict(tally([...complete(MIN_BASELINE), compare(late2026, known(days("GREY", "2027-01-08"), days("GREEN", "2027-01-04"), days("PAPER", "2027-01-13")), 2027)])),
      "gaps"
    ))

  it("fails on a home ROVA does not know", () =>
    assert.strictEqual(verdict(tally([...complete(MIN_BASELINE), compare(late2026, { kind: "unknown" }, 2027)])), "gaps"))
})
