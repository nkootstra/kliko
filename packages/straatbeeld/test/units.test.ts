/** The live test's judgement of units (`units.ts`), offline. */
import { assert, describe, it } from "@effect/vitest"
import { maxWithheld, pageLetter, unitProblems } from "./units.ts"

describe("units judgement", () => {
  it("fails when every unit is withheld, even if none shows its days", () => {
    const problems = unitProblems({ tried: 30, unitSameAsBare: 0, unitWithheld: 30 })
    assert.strictEqual(problems.length, 2)
    assert.isTrue(problems.some((p) => p.startsWith("look at it: Kliko withheld 30 of 30")))
  })

  it("fails at 4 withheld of 30, with look at it", () => {
    assert.deepStrictEqual(unitProblems({ tried: 30, unitSameAsBare: 25, unitWithheld: 4 }), [
      "look at it: Kliko withheld 4 of 30 sampled units, more than 3"
    ])
  })

  it("passes at 3 withheld of 30 with units showing their days", () => {
    assert.deepStrictEqual(unitProblems({ tried: 30, unitSameAsBare: 26, unitWithheld: 3 }), [])
  })

  it("fails when no unit shows its bare number's days, though none is withheld", () => {
    assert.deepStrictEqual(unitProblems({ tried: 30, unitSameAsBare: 0, unitWithheld: 0 }), [
      "no sampled unit shows its bare number's days (unitSameAsBare is 0)"
    ])
  })

  it("allows 1 of the nightly 6, never 2", () => {
    assert.strictEqual(maxWithheld(6), 1)
    assert.deepStrictEqual(unitProblems({ tried: 6, unitSameAsBare: 5, unitWithheld: 1 }), [])
    assert.strictEqual(unitProblems({ tried: 6, unitSameAsBare: 4, unitWithheld: 2 }).length, 1)
  })

  it("asks as Drimmelen's page posts: one letter in upper case, never an addition", () => {
    assert.strictEqual(pageLetter("a"), "A")
    assert.strictEqual(pageLetter(""), "")
  })
})
