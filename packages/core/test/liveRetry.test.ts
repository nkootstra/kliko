/**
 * The live checks ask once more after a failed lookup. The second answer is judged like any other (a home that
 * timed out and then shows other days, resolves elsewhere or is not found counts as exactly that), and the first
 * failure is still reported as flaky. A failure that repeats still fails the check.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Option from "effect/Option"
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
    const retried = yield* Fiber.join(fiber)
    return { outcome: retried.outcome, flaky: Option.getOrUndefined(retried.flaky), calls: yield* Ref.get(calls) }
  })

const TIMEOUT = "failed:timeout: Testcollector calendar: timeout"

describe("Testing.retryFailedOnce", () => {
  it.effect("keeps a failure that repeats, and calls it no flaky lookup", () =>
    Effect.gen(function*() {
      const { outcome, flaky, calls } = yield* run(["failed:page: unreadable page", "failed:page: unreadable page"])
      assert.strictEqual(outcome, "failed:page: unreadable page")
      assert.isUndefined(flaky)
      assert.strictEqual(calls, 2)
    }))

  it.effect("a one-off failure is flaky, and the second answer is the home's outcome", () =>
    Effect.gen(function*() {
      const { outcome, flaky, calls } = yield* run(["failed:grip: unreadable response", "nextYear"])
      assert.strictEqual(outcome, "nextYear")
      assert.strictEqual(flaky, "flaky:grip: unreadable response")
      assert.strictEqual(calls, 2)
    }))

  // The verdicts a live test reads from the outcome: none may hide behind the first try's timeout.
  it.effect.each([
    ["other days", "differs:1 missing, 0 extra"],
    ["another collector", "elsewhere"],
    ["not found", "missedPlain"],
    ["not found, a unit", "missedSuffix"],
    ["a short calendar", "short"],
    ["no days", "noSchedule"],
    ["days this year only", "thisYearOnly"]
  ] as const)("a first try that timed out, then %s: judged as that, and still flaky", ([, second]) =>
    Effect.gen(function*() {
      const { outcome, flaky } = yield* run([TIMEOUT, second])
      assert.strictEqual(outcome, second)
      assert.strictEqual(flaky, `flaky:${TIMEOUT.slice("failed:".length)}`)
    }))

  it.effect("keeps a failure's reason, in the new form and the old alike", () =>
    Effect.gen(function*() {
      assert.strictEqual((yield* run(["failed:unreadable: grip: unreadable response", "nextYear"])).flaky, "flaky:unreadable: grip: unreadable response")
      assert.strictEqual(
        (yield* run(["failed:refused: page: HTTP 403", "failed:refused: page: HTTP 403"])).outcome,
        "failed:refused: page: HTTP 403"
      )
      const issue = "failed:unreadable: result: unreadable response; issue: the page lists no year for a known address"
      assert.strictEqual((yield* run([issue, "nextYear"])).flaky, `flaky:${issue.slice("failed:".length)}`)
    }))

  it.effect("a second failure of another kind stays failed, with the second's reason", () =>
    Effect.gen(function*() {
      const { outcome, flaky } = yield* run([TIMEOUT, "failed:upstreamError: Testcollector calendar: HTTP 503"])
      assert.strictEqual(outcome, "failed:upstreamError: Testcollector calendar: HTTP 503")
      assert.isUndefined(flaky)
    }))

  it.effect("asks only once when the first answer is good", () =>
    Effect.gen(function*() {
      const { outcome, flaky, calls } = yield* run(["noSchedule"])
      assert.strictEqual(outcome, "noSchedule")
      assert.isUndefined(flaky)
      assert.strictEqual(calls, 1)
    }))
})

describe("Testing.outcomesOf and Testing.flakyOf", () => {
  it.effect("count every home once: its judged outcome, and its flaky first try beside it", () =>
    Effect.gen(function*() {
      const homes = [["nextYear"], [TIMEOUT, "elsewhere"], ["failed:x: HTTP 500", "failed:x: HTTP 500"], [TIMEOUT, "noSchedule"]]
      const retried = yield* Effect.forEach(homes, (answers) =>
        Effect.gen(function*() {
          const fiber = yield* Effect.forkChild(Testing.retryFailedOnce((yield* answering(answers)).attempt))
          yield* TestClock.adjust("2 seconds")
          return yield* Fiber.join(fiber)
        }))
      assert.deepStrictEqual(Testing.outcomesOf(retried), ["nextYear", "elsewhere", "failed:x: HTTP 500", "noSchedule"])
      assert.deepStrictEqual(Testing.flakyOf(retried), ["flaky:timeout: Testcollector calendar: timeout", "flaky:timeout: Testcollector calendar: timeout"])
    }))
})
