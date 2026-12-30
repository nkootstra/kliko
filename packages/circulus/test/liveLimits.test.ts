/**
 * The live test's limits by the number of addresses asked for: the nightly six homes keep the limits they had, and
 * an admission sample of 30 to 100 homes gets the nightly time a home, so it writes its counts before it is cut off.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Limits from "./liveLimits.ts"

describe("Circulus's live limits", () => {
  it("keep the nightly six homes' 300 s", () => {
    assert.deepStrictEqual([Limits.firstLimit(6), Limits.testTimeout(6)], [300_000, 300_000])
  })

  it("give 30 and 100 homes 50 s each, as the nightly six get", () => {
    assert.deepStrictEqual([Limits.firstLimit(30), Limits.testTimeout(30)], [1_500_000, 1_500_000])
    assert.deepStrictEqual([Limits.firstLimit(100), Limits.testTimeout(100)], [5_000_000, 5_000_000])
  })
})
