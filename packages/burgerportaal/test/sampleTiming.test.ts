import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as TestClock from "effect/testing/TestClock"
import { sampleTiming } from "./sampleTiming.ts"

describe("sampleTiming", () => {
  it.effect("counts successes and failures across attempts without storing either value", () =>
    Effect.gen(function*() {
      const timing = sampleTiming()
      const fiber = yield* Effect.forkChild(Effect.gen(function*() {
        const failed = yield* Effect.flip(timing.measure("resolve", Effect.delay(Effect.fail("private error"), 70)))
        const ok = yield* timing.measure("resolve", Effect.delay(Effect.succeed("private answer"), 30))
        yield* timing.measure("portal", Effect.sleep(200))
        return { failed, ok }
      }))
      yield* TestClock.adjust(300)
      assert.deepStrictEqual(yield* Fiber.join(fiber), { failed: "private error", ok: "private answer" })
      assert.deepStrictEqual(timing.totals, {
        draw: { calls: 0, ms: 0 },
        resolve: { calls: 2, ms: 100 },
        pickups: { calls: 0, ms: 0 },
        portal: { calls: 1, ms: 200 }
      })
      assert.strictEqual(sampleTiming().totals.resolve.calls, 0)
    }))
})
