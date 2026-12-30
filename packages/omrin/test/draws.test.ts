/**
 * Omrin's draw loop (`draws.ts`) after a refusal, with homes that ask nothing: what the refused municipality and every
 * later one report. The latch itself is tested in `packages/pdok/test/LiveRefusal.test.ts`.
 */
import { assert, describe, it } from "@effect/vitest"
import { Testing as CoreTesting } from "@kliko/core"
import { LiveRefusal } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import type * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import { TestClock } from "effect/testing"
import { drawHomes } from "./draws.ts"

/** Homes answering `answers` in turn through `refusal`; each answer that is not `failed:` counts as compared. */
const homes = (refusal: LiveRefusal.Latch, answers: ReadonlyArray<string>) => {
  const state = { drawn: 0, compared: 0 }
  const drawOne = Effect.suspend(() => {
    const answer = answers[state.drawn] ?? "nextYear"
    state.drawn += 1
    return Effect.map(
      refusal.ask(Effect.sync(() => {
        if (!answer.startsWith("failed:")) state.compared += 1
        return answer
      })),
      (retried) => ({ retried, hasSuffix: false })
    )
  })
  return { state, drawOne }
}

/** What a municipality's counts line says about its homes (`tried` and `failed` in `live.test.ts`). */
const reported = (drawn: ReadonlyArray<{ readonly retried: CoreTesting.Retried<string> }>) => {
  const outcomes = CoreTesting.outcomesOf(Arr.map(drawn, (x) => x.retried))
  return { tried: outcomes.length, failed: Arr.filter(outcomes, (o) => o.startsWith("failed:")) }
}

/**
 * One municipality's draws on the test clock. It must end within 10 seconds of clock time: each failed home's second
 * try waits the helper's 2 seconds, and at most three homes fail before the latch halts the run.
 */
const run = (refusal: LiveRefusal.Latch, answers: ReadonlyArray<string>, pace: Duration.Input = "1 millis") =>
  Effect.gen(function*() {
    const { drawOne, state } = homes(refusal, answers)
    const fiber = yield* Effect.forkChild(
      drawHomes({ samples: 4, maxDraws: 12, refusal, compared: () => state.compared, drawOne, pace })
    )
    yield* TestClock.adjust("10 seconds")
    assert.isDefined(fiber.pollUnsafe(), "the draws end within 10 seconds")
    const drawn = yield* Fiber.join(fiber)
    return { ...reported(drawn), drawn: state.drawn }
  })

describe("Omrin's draws after a refusal (offline)", () => {
  it.effect("a municipality after the refused one is stopped by that refusal, names its status, and draws nothing", () =>
    Effect.gen(function*() {
      const refusal = LiveRefusal.makeLatch("Omrin")
      // The municipality before it: one home's oracle form answered 403.
      const before = yield* run(refusal, ["nextYear", "failed:oracle page form HTTP 403"])
      assert.deepStrictEqual(before, { tried: 2, failed: ["failed:oracle page form HTTP 403"], drawn: 2 })
      const after = yield* run(refusal, [])
      assert.deepStrictEqual(after, { tried: 1, failed: [LiveRefusal.stoppedAfter("Omrin", 403)], drawn: 0 })
    }))

  it.effect("names a 429 as 429", () =>
    Effect.gen(function*() {
      const refusal = LiveRefusal.makeLatch("Omrin")
      yield* run(refusal, ["failed:lookup HTTP 429"])
      assert.deepStrictEqual((yield* run(refusal, [])).failed, [LiveRefusal.stoppedAfter("Omrin", 429)])
    }))

  it.effect("on a night without a refusal, draws until enough homes are compared and adds nothing", () =>
    Effect.gen(function*() {
      const refusal = LiveRefusal.makeLatch("Omrin")
      assert.deepStrictEqual(yield* run(refusal, ["nextYear", "failed:oracle page post HTTP 500"]), {
        tried: 5,
        failed: ["failed:oracle page post HTTP 500"],
        drawn: 5
      })
      assert.isFalse(refusal.refused())
    }))

  it.effect("waits no pace after the refusal", () =>
    Effect.gen(function*() {
      const refusal = LiveRefusal.makeLatch("Omrin")
      // An hour's pace: the run ends within 10 seconds (the refused home's own second try) only if it is not waited.
      const ended = yield* run(refusal, ["failed:oracle page form HTTP 403"], "1 hour")
      assert.deepStrictEqual(ended, { tried: 1, failed: ["failed:oracle page form HTTP 403"], drawn: 1 })
    }))

  it.effect("Omrin unreachable: the municipality it happened in names its failures, a later one is stopped as unreachable", () =>
    Effect.gen(function*() {
      const refusal = LiveRefusal.makeLatch("Omrin")
      const network = "failed:network: lookup: network"
      // Each failed home is asked twice: three homes in a row, then nothing more.
      const during = yield* run(refusal, Arr.makeBy(12, () => network))
      assert.deepStrictEqual(during, { tried: 3, failed: [network, network, network], drawn: 3 })
      const after = yield* run(refusal, [])
      assert.deepStrictEqual(after, { tried: 1, failed: [LiveRefusal.unreachableAfter("Omrin", "network")], drawn: 0 })
    }))
})

