import { assert, describe, it } from "@effect/vitest"
import { type Days, profile, tally, verdict } from "./typeSurvey.ts"

const d = (key: string, ...dates: ReadonlyArray<string>): Days => ({ key, unverified: false, dates })

describe("type survey", () => {
  it("compares October to December of the year before with February on", () => {
    assert.strictEqual(profile([d("GREY", "2026-10-05", "2027-02-01"), d("PAPER", "2026-12-31", "2027-12-31")], 2027).outcome, "complete")
    assert.deepInclude(profile([d("GREY", "2026-10-05", "2027-03-01"), d("PAPER", "2026-11-02")], 2027), { outcome: "loseOne", lost: ["PAPER"] })
    // January alone is not the year: Reinis published some homes only through 9 January 2027.
    assert.strictEqual(profile([d("PAPER", "2026-11-02", "2027-01-09"), d("PACKAGES", "2026-12-01")], 2027).outcome, "none")
    assert.strictEqual(profile([d("GREY", "2026-09-30", "2027-01-31")], 2027).outcome, "outside")
  })

  it("never counts a tree round, branches, textile or an unmapped type as a bin", () => {
    assert.strictEqual(profile([d("TREE", "2027-01-09")], 2027).outcome, "treeOnly")
    assert.strictEqual(profile([d("GREY", "2026-10-05"), d("TREE", "2027-01-09"), d("BRANCHES", "2027-03-01")], 2027).outcome, "none")
    assert.strictEqual(profile([{ key: "Unknown", unverified: true, dates: ["2026-10-05", "2027-03-01"] }], 2027).outcome, "noSchedule")
    assert.strictEqual(profile([], 2027).outcome, "noSchedule")
  })

  it("starts a collector's first year as new, never as complete", () => {
    assert.strictEqual(profile([d("GREY", "2027-02-03")], 2027).outcome, "new")
    const t = tally([profile([d("GREY", "2027-02-03")], 2027), profile([d("TREE", "2027-01-09")], 2027), { miss: "notFound164" }])
    assert.strictEqual(verdict(t), "noBaseline")
    assert.deepStrictEqual(t.outcomes, { new: 1, treeOnly: 1, notFound164: 1 })
  })

  it("is complete only when every home with a baseline kept every type", () => {
    const complete = profile([d("GREY", "2026-10-05", "2027-02-01")], 2027)
    assert.strictEqual(verdict(tally([complete, { miss: "unitMissing" }])), "complete")
    const lose = profile([d("GREY", "2026-10-05", "2027-03-01"), d("PAPER", "2026-11-02")], 2027)
    const none = profile([d("PAPER", "2026-11-02"), d("PACKAGES", "2026-12-01")], 2027)
    const t = tally([complete, lose, none])
    assert.strictEqual(verdict(t), "gaps")
    assert.deepStrictEqual(t.lostTypes, { PAPER: 1 })
    assert.deepStrictEqual(t.noneHad, { PAPER: 1, PACKAGES: 1 })
    assert.strictEqual(verdict(tally([complete, profile([d("TREE", "2027-01-09")], 2027)])), "gaps")
  })
})
