/**
 * The live test's limits by the number of addresses asked for: the nightly six homes keep the limits they had, and
 * an admission sample of 30 to 100 homes gets the nightly time a home, so it writes its counts before it is cut off.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Limits from "./liveLimits.ts"

describe("Afvalhulp's live limits", () => {
  it("keep the nightly six homes' 45 minutes for the test, and never cut the first sample before it", () => {
    assert.deepStrictEqual([Limits.firstLimit(6), Limits.testTimeout(6)], [2_700_000, 2_700_000])
  })

  it("give 30 and 100 homes 150 s each beyond the recheck's share, as the nightly six get", () => {
    assert.deepStrictEqual([Limits.firstLimit(30), Limits.testTimeout(30)], [6_300_000, 6_300_000])
    assert.deepStrictEqual([Limits.firstLimit(100), Limits.testTimeout(100)], [16_800_000, 16_800_000])
  })
})
