/**
 * The live test's limits by the number of addresses asked for: the nightly six homes keep the limits they had, and
 * an admission sample of 30 to 100 homes gets the nightly time a home, so it writes its counts before it is cut off.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Limits from "./liveLimits.ts"

describe("ROVA's live limits", () => {
  it("keep the nightly six homes' 180 s", () => {
    assert.deepStrictEqual([Limits.firstLimit(6), Limits.testTimeout(6)], [180_000, 180_000])
  })

  it("give 30 and 100 homes 30 s each, as the nightly six get", () => {
    assert.deepStrictEqual([Limits.firstLimit(30), Limits.testTimeout(30)], [900_000, 900_000])
    assert.deepStrictEqual([Limits.firstLimit(100), Limits.testTimeout(100)], [3_000_000, 3_000_000])
  })
})
