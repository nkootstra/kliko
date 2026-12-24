/**
 * The refusal latch (`refusal.ts`): after 21south's first HTTP 429 the live test asks nothing more. Counted against an
 * in-memory 21south that refuses every request from the tenth on, as a rate limit does.
 */
import { assert, describe, it } from "@effect/vitest"
import { Testing as CoreTesting } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { readFileSync } from "node:fs"
import { isRateLimited, makeLatch, STOPPED } from "./refusal.ts"

/** A 21south that answers the first `allowed` requests and refuses every later one with 429; counts what it was asked. */
const limited = (allowed: number) => {
  const asked = { count: 0 }
  /** One home: up to `requests` requests, stopping at the first refused one; its outcome in the live test's words. */
  const home = (requests: number): Effect.Effect<string> =>
    Effect.sync(() => {
      for (let i = 0; i < requests; i++) {
        asked.count += 1
        if (asked.count > allowed) return "failed:address: HTTP 429"
      }
      return "nextYear"
    })
  return { asked, home }
}

describe("the refusal latch", () => {
  it("reads a 429 from the data API, the portal and a neighbour's verdict, never PDOK's, and nothing else", () => {
    assert.isTrue(isRateLimited("failed:address: HTTP 429"))
    assert.isTrue(isRateLimited("failed:oracle portal HTTP 429 at search"))
    assert.isTrue(isRateLimited("CollectorUnavailable (address: HTTP 429)"))
    assert.isFalse(isRateLimited("failed:address: HTTP 500"))
    assert.isFalse(isRateLimited("failed:address: HTTP 4290"))
    assert.isFalse(isRateLimited("nextYear"))
    assert.isFalse(isRateLimited("failed:address register: HTTP 429"), "PDOK's register refusing is not 21south's")
  })

  it.effect("20 homes of 3 requests, refused from the tenth request: 43 requests without the latch, 10 with it", () =>
    Effect.gen(function*() {
      // Before: the refused home is asked again, and every later home twice, all into the limit.
      const before = limited(9)
      const unlatched = yield* Effect.forEach(Arr.makeBy(20, () => 3), (n) => CoreTesting.retryFailedOnce(before.home(n), "0 millis"))
      assert.strictEqual(before.asked.count, 9 + 17 * 2)
      assert.strictEqual(unlatched.filter((o) => o.startsWith("failed:")).length, 17)

      // After: the first 429 stops the run. The refused home's second try and every later home make no request.
      const after = limited(9)
      const latch = makeLatch()
      const latched = yield* Effect.forEach(Arr.makeBy(20, () => 3), (n) => CoreTesting.retryFailedOnce(latch.guard(after.home(n)), "0 millis"))
      assert.strictEqual(after.asked.count, 10)
      assert.isTrue(latch.refused())
      assert.deepStrictEqual(latched.slice(0, 3), ["nextYear", "nextYear", "nextYear"])
      // The refused home keeps its own 429 (asked once), so the run says which request was refused.
      assert.strictEqual(latched[3], "failed:address: HTTP 429")
      // Every later home fails as stopped: none passes, none is asked.
      assert.deepStrictEqual(latched.slice(4), Arr.makeBy(16, () => STOPPED))
    }))

  it.effect("lets every lookup through while 21south answers, a 500 included", () =>
    Effect.gen(function*() {
      const latch = makeLatch()
      const outcomes = yield* Effect.forEach(["nextYear", "failed:address: HTTP 500", "missedPlain"], (o) => latch.guard(Effect.succeed(o)))
      assert.deepStrictEqual(outcomes, ["nextYear", "failed:address: HTTP 500", "missedPlain"])
      assert.isFalse(latch.refused())
    }))
})

describe("the live test's wiring of the refusal latch", () => {
  const source = readFileSync(new URL("./live.test.ts", import.meta.url), "utf8")

  it("guards every home, neighbour and own-answer lookup, and the missed-units diagnostic", () => {
    assert.include(source, "CoreTesting.retryFailedOnce(latch.guard(attempt(s)), PACE)")
    assert.strictEqual(source.split("latch.guard(collector.findAddresses(query).pipe(").length - 1, 2)
    assert.include(source, "? Effect.succeed(`${collector}: ${STOPPED}`)")
  })

  it("waits PACE after a lookup only while 21south answers", () => {
    assert.strictEqual(source.split("latch.refused() ? Effect.void : Effect.sleep(PACE)").length - 1, 3)
  })
})
