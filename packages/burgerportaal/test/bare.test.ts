/** `bareVerdict`, offline: fixed words and counts, no addresses. */
import { assert, describe, it } from "@effect/vitest"
import { bareVerdict } from "./bare.ts"

const days = ["2027-01-04|GREY", "2027-01-11|GREEN", "2027-01-18|PAPER"]

describe("bareVerdict", () => {
  it("Kliko's days for the unit are the bare number's", () => {
    assert.strictEqual(bareVerdict(days, [...days].reverse()), "same as the bare number (3 days)")
  })

  it("counts the days Kliko misses and the days it adds", () => {
    assert.strictEqual(bareVerdict(["2027-01-04|GREY", "2027-01-25|PMD"], days), "differs from the bare number: 2 missing, 1 extra")
  })

  it("Kliko lists nothing for the unit", () => {
    assert.strictEqual(bareVerdict(undefined, days), "Kliko unavailable, bare number has 3 days")
  })

  it("the bare number opens no calendar", () => {
    assert.strictEqual(bareVerdict(days, undefined), "bare number opens no calendar")
    assert.strictEqual(bareVerdict(undefined, undefined), "bare number opens no calendar")
  })
})
