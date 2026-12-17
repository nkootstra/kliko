/**
 * Next year's calendar in the live test: a sample with no home to judge is rechecked once, never
 * passed; everything else is judged as before.
 */
import { assert, describe, it } from "@effect/vitest"
import { judge } from "./judge.ts"

const first = (nextYear: number, thisYearOnly: number, tolerates = false, asked = 6) =>
  judge({ asked, nextYear, thisYearOnly }, "first", tolerates)
const recheck = (nextYear: number, thisYearOnly: number, tolerates = false) =>
  judge({ asked: 90, nextYear, thisYearOnly }, "recheck", tolerates)

describe("judge", () => {
  it("rechecks a nightly sample with no home to judge, and never passes it", () => {
    assert.strictEqual(first(0, 0), "recheck")
    assert.strictEqual(first(0, 0, true), "recheck")
  })

  it("fails a sample with no home to judge that cannot be rechecked", () => {
    assert.strictEqual(first(0, 0, false, 30), "noHomes")
    assert.strictEqual(recheck(0, 0), "noHomes")
    assert.strictEqual(recheck(0, 0, true), "noHomes")
  })

  it("without the 1 in 30, any home with this year only fails at once", () => {
    assert.strictEqual(first(1, 0), "pass")
    assert.strictEqual(first(5, 1), "fail")
    assert.strictEqual(first(0, 1), "fail")
    assert.strictEqual(recheck(1, 0), "pass")
    assert.strictEqual(recheck(29, 1), "fail")
  })

  it("with the 1 in 30, judges as LiveSample.nextYearVerdict does", () => {
    assert.strictEqual(first(5, 1, true), "recheck")
    assert.strictEqual(first(0, 1, true), "recheck")
    assert.strictEqual(recheck(29, 1, true), "pass")
    assert.strictEqual(recheck(28, 2, true), "fail")
    assert.strictEqual(recheck(10, 0, true), "tooFew")
  })
})
