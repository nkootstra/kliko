import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"

/** One sample. Count completed operations, including typed failures on the first attempt. */
export const sampleTiming = () => {
  const totals = {
    draw: { calls: 0, ms: 0 },
    resolve: { calls: 0, ms: 0 },
    pickups: { calls: 0, ms: 0 },
    portal: { calls: 0, ms: 0 }
  }
  const measure = <A, E, R>(stage: keyof typeof totals, operation: Effect.Effect<A, E, R>) =>
    Effect.gen(function*() {
      const [elapsed, result] = yield* Effect.timed(Effect.result(operation))
      totals[stage].calls++
      totals[stage].ms += Math.round(Duration.toMillis(elapsed))
      return yield* Effect.fromResult(result)
    })
  return { measure, totals }
}
