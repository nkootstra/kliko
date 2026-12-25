/**
 * Omrin's live draw loop for one municipality, apart from `live.test.ts` so it can be tested offline without drawing
 * from PDOK there (`apps/mcp/test/liveOffline.test.ts`).
 */
import type { Testing as CoreTesting } from "@kliko/core"
import { LiveRefusal } from "@kliko/pdok/testing"
import type * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"

/** One drawn home: its judged outcome, and whether PDOK gave it a letter or addition. */
export interface Drawn<O extends string> {
  readonly retried: CoreTesting.Retried<O>
  readonly hasSuffix: boolean
}

/**
 * Draws homes one at a time (`drawOne`, which asks through `refusal`) until `samples` are compared, `maxDraws` are
 * drawn, or the latch has halted the run (a 403 or 429, or Omrin unreachable). After that nothing more is drawn and no
 * pace is waited. A municipality after the halted one draws nothing: it gets one stopped home that names why, so it
 * fails as stopped by that refusal or outage, never as "not enough homes compared" with nothing tried (which the
 * nightly summary would not count as either). The municipality the run halted in already names its refusal or its
 * failures, and gets nothing added.
 */
export const drawHomes = <O extends string, E, R>(options: {
  readonly samples: number
  readonly maxDraws: number
  readonly refusal: LiveRefusal.Latch
  readonly compared: () => number
  readonly drawOne: Effect.Effect<Drawn<O | LiveRefusal.Stopped>, E, R>
  readonly pace: Duration.Input
}): Effect.Effect<ReadonlyArray<Drawn<O | LiveRefusal.Stopped>>, E, R> =>
  Effect.gen(function*() {
    const { compared, drawOne, maxDraws, pace, refusal, samples } = options
    const drawn: Array<Drawn<O | LiveRefusal.Stopped>> = []
    // Halted before this municipality drew a home: nothing of its own names why, so a stopped home is added below.
    const haltedBefore = refusal.halted()
    const draw: Effect.Effect<void, E, R> = Effect.suspend(() =>
      compared() >= samples || drawn.length >= maxDraws || refusal.halted()
        ? Effect.void
        : drawOne.pipe(
          Effect.tap((home) => Effect.sync(() => drawn.push(home))),
          Effect.tap(() => refusal.halted() ? Effect.void : Effect.sleep(pace)),
          Effect.flatMap(() => draw)
        ))
    yield* draw
    if (haltedBefore && compared() < samples) {
      drawn.push({ retried: { outcome: refusal.stopped(), flaky: Option.none() }, hasSuffix: false })
    }
    return drawn
  })
