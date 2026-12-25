/** A collector's refusal in a live test (`LiveRefusal`): the first 403 or 429 stops the run, and names its status. */
import { assert, describe, it } from "@effect/vitest"
import { Testing as CoreTesting } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Option from "effect/Option"
import { TestClock } from "effect/testing"
import { LiveRefusal } from "../testing/index.ts"

/** A collector that answers the first `allowed` requests and refuses every later one with `status`; counts what it was asked. */
const limited = (allowed: number, status: 403 | 429) => {
  const asked = { count: 0 }
  const home = Effect.sync(() => (asked.count += 1) > allowed ? `failed:refused: lookup: HTTP ${status}` : "nextYear")
  return { asked, home }
}

describe("LiveRefusal", () => {
  it("reads a 403 or 429 from the collector or its oracle, never PDOK's register, and nothing else", () => {
    assert.isTrue(LiveRefusal.isRefusal("failed:refused: lookup: HTTP 403"))
    assert.isTrue(LiveRefusal.isRefusal("failed:rateLimited: calendar: HTTP 429"))
    assert.isTrue(LiveRefusal.isRefusal("failed:oracle HTTP 429"))
    assert.isTrue(LiveRefusal.isRefusal("failed:oracle form page HTTP 403"))
    assert.isFalse(LiveRefusal.isRefusal("failed:refused: lookup: HTTP 404"))
    assert.isFalse(LiveRefusal.isRefusal("failed:upstreamError: lookup: HTTP 500"))
    assert.isFalse(LiveRefusal.isRefusal("failed:oracle PDF HTTP 400"))
    assert.isFalse(LiveRefusal.isRefusal("failed:refused: lookup: HTTP 4031"))
    assert.isFalse(LiveRefusal.isRefusal("AddressNotFound"))
    assert.isFalse(LiveRefusal.isRefusal("failed:unavailable: address register: HTTP 429"), "PDOK's register is not the collector")
  })

  it.effect.each([403, 429] as const)("stops at the first %s: the refused home asked once, every later home stopped unasked, named by status", (status) =>
    Effect.gen(function*() {
      const collector = limited(3, status)
      const latch = LiveRefusal.makeLatch("Testcollector")
      const retried = yield* Effect.forEach(Arr.makeBy(8, () => 0), () => latch.ask(collector.home, "0 millis"))
      const outcomes = CoreTesting.outcomesOf(retried)
      assert.deepStrictEqual(outcomes.slice(0, 3), ["nextYear", "nextYear", "nextYear"])
      assert.strictEqual(outcomes[3], `failed:refused: lookup: HTTP ${status}`)
      assert.deepStrictEqual(outcomes.slice(4), Arr.makeBy(4, () => LiveRefusal.stoppedAfter("Testcollector", status)))
      assert.strictEqual(collector.asked.count, 4, "nothing asked after the refusal, the refused home not again")
      assert.deepStrictEqual(CoreTesting.flakyOf(retried), [])
      assert.isTrue(latch.refused())
      // A stopped home is a failure: a run that stops fails.
      assert.isTrue(outcomes.slice(4).every((o) => o.startsWith("failed:")))
    }))

  it("names only the status that stopped it, so the summary reads it first", () => {
    assert.match(LiveRefusal.stoppedAfter("Irado", 403), /\bHTTP 403\b/)
    assert.notMatch(LiveRefusal.stoppedAfter("Irado", 403), /\bHTTP 429\b/)
    assert.match(LiveRefusal.stoppedAfter("Irado", 429), /\bHTTP 429\b/)
    assert.notMatch(LiveRefusal.stoppedAfter("Irado", 429), /\bHTTP 403\b/)
  })

  it.effect("lets every lookup through while the collector answers, a 500 retried and judged by its second answer", () =>
    Effect.gen(function*() {
      const latch = LiveRefusal.makeLatch("Testcollector")
      const answers = ["failed:upstreamError: lookup: HTTP 500", "nextYear"]
      const attempt = Effect.sync(() => answers.shift() ?? "nextYear")
      const retried = yield* latch.ask(attempt, "0 millis")
      assert.strictEqual(retried.outcome, "nextYear")
      assert.strictEqual(Option.getOrUndefined(retried.flaky), "flaky:upstreamError: lookup: HTTP 500")
      assert.isFalse(latch.refused())
    }))

  it.effect("a stopped home waits for nothing", () =>
    Effect.gen(function*() {
      const latch = LiveRefusal.makeLatch("Testcollector")
      yield* latch.guard(Effect.succeed("failed:refused: lookup: HTTP 403"))
      const fiber = yield* Effect.forkChild(latch.ask(Effect.succeed("nextYear"), "10 seconds"))
      yield* TestClock.adjust("0 millis")
      const done = fiber.pollUnsafe()
      assert.isDefined(done)
      assert.isTrue(done !== undefined && Exit.isSuccess(done))
    }))
})
