/**
 * The live test's limits by the number of addresses asked for: the nightly six homes keep the limits they had, and
 * an admission sample of 30 to 100 homes gets time for its size, so it writes its counts before it is cut off.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Limits from "./liveLimits.ts"

describe("MijnAfvalwijzer's live limits", () => {
  it("keep the nightly six homes' limits: 180 s for the first sample, 300 s for a partial entry's, 2,110 s for the test", () => {
    assert.deepStrictEqual([Limits.firstLimit(6, false), Limits.firstLimit(6, true), Limits.testTimeout(6)], [180_000, 300_000, 2_110_000])
  })

  it("give Katwijk's first sample room for the redraw's cap of 12 homes (360 s), within the test's unchanged 2,110 s", () => {
    assert.deepStrictEqual([Limits.firstLimit(6, false, 12), Limits.firstLimit(30, false, 12), Limits.testTimeout(6)], [360_000, 900_000, 2_110_000])
    assert.isAtMost(Limits.firstLimit(6, false, 12) + Limits.RECHECK_LIMIT, Limits.testTimeout(6))
  })

  it("give 30 homes 900 s, and the test room for it", () => {
    assert.deepStrictEqual([Limits.firstLimit(30, false), Limits.firstLimit(30, true), Limits.testTimeout(30)], [900_000, 300_000, 2_110_000])
  })

  it("give 100 homes 50 minutes, a partial entry's 100 addresses 1,000 s, and the test room for the first sample and its recheck", () => {
    assert.deepStrictEqual([Limits.firstLimit(100, false), Limits.firstLimit(100, true), Limits.testTimeout(100)], [3_000_000, 1_000_000, 3_460_000])
  })
})
