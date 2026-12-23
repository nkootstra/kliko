/** A live sample that stops before it is judged still names why, in fixed words, before its test's timeout. */
import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Schema from "effect/Schema"
import * as TestClock from "effect/testing/TestClock"
import { LiveSample } from "@kliko/pdok/testing"
import { MARGIN, reportIfStopped, sampleLimit, timeoutFor } from "./stopped.ts"

class SampleFailed extends Schema.TaggedError<SampleFailed>()("SampleFailed", { detail: Schema.String }) {}

const MINUTE = 60_000

describe("reportIfStopped", () => {
  it.effect("names a failed sample by its tag, never its message", () =>
    Effect.gen(function*() {
      const lines: Array<string> = []
      const failed = new SampleFailed({ detail: "0000ZZ 1" })
      yield* Effect.flip(reportIfStopped(Effect.fail(failed), MINUTE, (reason) => lines.push(reason)))
      assert.deepStrictEqual(lines, ["SampleFailed"])
    }))

  it.effect("names PDOK refusing a draw with its status, so the summary shows the refusal", () =>
    Effect.gen(function*() {
      const lines: Array<string> = []
      const refused = new LiveSample.SampleShort({ wanted: 6, got: 2, failed: 1, empty: 0, refused: 429 })
      yield* Effect.flip(reportIfStopped(Effect.fail(refused), MINUTE, (reason) => lines.push(reason)))
      yield* Effect.flip(reportIfStopped(Effect.fail(new LiveSample.SampleFailed({ reason: "RefusedBefore", status: 403 })), MINUTE, (reason) => lines.push(reason)))
      assert.deepStrictEqual(lines, ["SampleShort HTTP 429", "SampleFailed HTTP 403"])
    }))

  it.effect("names a sample that runs past its limit as timeout", () =>
    Effect.gen(function*() {
      const lines: Array<string> = []
      const fiber = yield* Effect.forkChild(reportIfStopped(Effect.never, MINUTE, (reason) => lines.push(reason)))
      yield* TestClock.adjust(MINUTE)
      const error = yield* Effect.flip(Fiber.join(fiber))
      assert.strictEqual(error._tag, "SampleTimeout")
      assert.deepStrictEqual(lines, ["timeout"])
    }))

  it.effect("one deadline covers every step: a slow count and a slow sample together time out at the limit", () =>
    Effect.gen(function*() {
      const lines: Array<string> = []
      const limit = sampleLimit(2)
      // Each step alone fits the limit; together they do not.
      const step = Effect.sleep(Math.ceil(limit * 0.6))
      const fiber = yield* Effect.forkChild(reportIfStopped(Effect.andThen(step, step), limit, (reason) => lines.push(reason)))
      yield* TestClock.adjust(limit)
      assert.deepStrictEqual(lines, ["timeout"])
      yield* Effect.flip(Fiber.join(fiber))
    }))

  it.effect("names an interrupted sample", () =>
    Effect.gen(function*() {
      const lines: Array<string> = []
      const fiber = yield* Effect.forkChild(reportIfStopped(Effect.never, MINUTE, (reason) => lines.push(reason)))
      yield* Effect.yieldNow
      yield* Fiber.interrupt(fiber)
      assert.deepStrictEqual(lines, ["interrupted"])
    }))

  it.effect("names a defect, and writes nothing for a sample that is judged", () =>
    Effect.gen(function*() {
      const lines: Array<string> = []
      yield* Effect.exit(reportIfStopped(Effect.die("boom"), MINUTE, (reason) => lines.push(reason)))
      assert.strictEqual(yield* reportIfStopped(Effect.succeed(6), MINUTE, (reason) => lines.push(reason)), 6)
      assert.deepStrictEqual(lines, ["defect"])
    }))
})

describe("sampleLimit", () => {
  it("ends at least 15 seconds before its test's timeout, for every sample size the nightly and an admission use", () => {
    assert.strictEqual(MARGIN, 15_000)
    for (const samples of Array.from({ length: 30 }, (_, i) => i + 1)) {
      assert.isAtMost(sampleLimit(samples), timeoutFor(samples) - 15_000)
      assert.isAbove(sampleLimit(samples), 0)
    }
  })
})
