/** A live sample that stops before it is judged still names why, in fixed words. */
import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Schema from "effect/Schema"
import * as TestClock from "effect/testing/TestClock"
import { reportIfStopped } from "./stopped.ts"

class SampleFailed extends Schema.TaggedError<SampleFailed>()("SampleFailed", { detail: Schema.String }) {}

describe("reportIfStopped", () => {
  it.effect("names a failed sample by its tag, never its message", () =>
    Effect.gen(function*() {
      const lines: Array<string> = []
      const failed = new SampleFailed({ detail: "0000ZZ 1" })
      yield* Effect.flip(reportIfStopped(Effect.fail(failed), "1 minute", (reason) => lines.push(reason)))
      assert.deepStrictEqual(lines, ["SampleFailed"])
    }))

  it.effect("names a sample that runs past its limit as timeout", () =>
    Effect.gen(function*() {
      const lines: Array<string> = []
      const fiber = yield* Effect.forkChild(reportIfStopped(Effect.never, "1 minute", (reason) => lines.push(reason)))
      yield* TestClock.adjust("1 minute")
      const error = yield* Effect.flip(Fiber.join(fiber))
      assert.strictEqual(error._tag, "SampleTimeout")
      assert.deepStrictEqual(lines, ["timeout"])
    }))

  it.effect("names a defect, and writes nothing for a sample that is judged", () =>
    Effect.gen(function*() {
      const lines: Array<string> = []
      yield* Effect.exit(reportIfStopped(Effect.die("boom"), "1 minute", (reason) => lines.push(reason)))
      assert.strictEqual(yield* reportIfStopped(Effect.succeed(6), "1 minute", (reason) => lines.push(reason)), 6)
      assert.deepStrictEqual(lines, ["defect"])
    }))
})
