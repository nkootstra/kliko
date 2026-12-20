/**
 * The live checks ask once more after a failed lookup: a one-off bad answer is
 * reported as flaky, a failure that repeats still fails the check.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Ref from "effect/Ref"
import { TestClock } from "effect/testing"
import { Testing } from "../src/index.ts"

const answering = (answers: ReadonlyArray<string>) =>
  Effect.gen(function*() {
    const calls = yield* Ref.make(0)
    const attempt = Ref.getAndUpdate(calls, (n) => n + 1).pipe(Effect.map((n) => answers[n] ?? "nextYear"))
    return { attempt, calls }
  })

const run = (answers: ReadonlyArray<string>) =>
  Effect.gen(function*() {
    const { attempt, calls } = yield* answering(answers)
    const fiber = yield* Effect.forkChild(Testing.retryFailedOnce(attempt))
    yield* TestClock.adjust("2 seconds")
    const outcome = yield* Fiber.join(fiber)
    return { outcome, calls: yield* Ref.get(calls) }
  })

describe("Testing.retryFailedOnce", () => {
  it.effect("keeps a failure that repeats", () =>
    Effect.gen(function*() {
      const { outcome, calls } = yield* run(["failed:page: unreadable page", "failed:page: unreadable page"])
      assert.strictEqual(outcome, "failed:page: unreadable page")
      assert.strictEqual(calls, 2)
    }))

  it.effect("reports a one-off failure as flaky", () =>
    Effect.gen(function*() {
      const { outcome, calls } = yield* run(["failed:grip: unreadable response", "nextYear"])
      assert.strictEqual(outcome, "flaky:grip: unreadable response")
      assert.strictEqual(calls, 2)
    }))

  it.effect("keeps a failure's reason, in the new form and the old alike", () =>
    Effect.gen(function*() {
      assert.strictEqual((yield* run(["failed:unreadable: grip: unreadable response", "nextYear"])).outcome, "flaky:unreadable: grip: unreadable response")
      assert.strictEqual(
        (yield* run(["failed:refused: page: HTTP 403", "failed:refused: page: HTTP 403"])).outcome,
        "failed:refused: page: HTTP 403"
      )
      const issue = "failed:unreadable: result: unreadable response; issue: the page lists no year for a known address"
      assert.strictEqual((yield* run([issue, "nextYear"])).outcome, `flaky:${issue.slice("failed:".length)}`)
    }))

  it.effect("asks only once when the first answer is good", () =>
    Effect.gen(function*() {
      const { outcome, calls } = yield* run(["noSchedule"])
      assert.strictEqual(outcome, "noSchedule")
      assert.strictEqual(calls, 1)
    }))
})
