/**
 * A collector's refusal in a live test: once the collector answers HTTP 403 (a block page, a refused client) or 429
 * (too many requests), the test asks it nothing more. The refused lookup's second try answers its own refusal, and
 * every later home or neighbour answers {@link stoppedAfter} that status without a request. That is a `failed:`
 * outcome, so a stopped run fails, never passes on fewer homes. The status is named, so the nightly summary counts a
 * 429 night as 429 and a 403 night as 403 (`scripts/live-signals.ts` reads the first `HTTP <status>`).
 *
 * PDOK's own refusals stop its draws already (`LiveSample.isRefused`); PDOK's address register refusing a lookup
 * (`address register: HTTP 429`, core's wording) is not the collector's and never sets this latch. The SDKs' own
 * retries of one request (`Upstream`'s policy) are production behaviour and stay as they are.
 *
 * Use it only where the collector never answers 403 or 429 for one address as an ordinary answer: check the SDK and
 * the package's VERIFICATION.md first. Fixed words only: an outcome here is already a tag or fixed wording.
 */
import { Testing as CoreTesting } from "@kliko/core"
import type * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"

/** The statuses that stop a run: the same as PDOK's draws stop at (`LiveSample.REFUSED_STATUSES`). */
export type Status = 403 | 429

/** Whether an outcome or verdict, in fixed words, says the collector (or its oracle) refused with HTTP 403 or 429. */
export const isRefusal = (outcome: string): boolean => /\bHTTP (403|429)\b/.test(outcome) && !outcome.includes("address register: ")

/** What every later lookup answers once `collector` has refused one by `status`: no request is made. */
export const stoppedAfter = (collector: string, status: Status) =>
  `failed:stopped: ${collector} answered HTTP ${status} earlier in this run, so nothing more is asked` as const

/** What a lookup answers after a refusal. */
export type Stopped = ReturnType<typeof stoppedAfter>

/** The status a refusing outcome names (its first `HTTP 403` or `HTTP 429`). */
const statusOf = (outcome: string): Status => (/\bHTTP (403|429)\b/.exec(outcome)?.[1] === "403" ? 403 : 429)

/** A test file's refusal latch: set by the collector's first 403 or 429, never cleared. */
export interface Latch {
  /** Whether the collector has refused a request in this run. */
  readonly refused: () => boolean
  /** What a lookup answers now that the collector has refused one. */
  readonly stopped: () => Stopped
  /** Runs `attempt` unless the collector refused earlier (then {@link stopped}, with no request); a refusal in its outcome sets the latch. */
  readonly guard: <O extends string, R>(attempt: Effect.Effect<O, never, R>) => Effect.Effect<O | Stopped, never, R>
  /**
   * One home: asked under the latch, a failed one asked once more after `wait` and judged by its second answer
   * (`CoreTesting.retryFailedOnce`). After a refusal a home is stopped at once, with no second try and no wait.
   */
  readonly ask: <O extends string, R>(
    attempt: Effect.Effect<O, never, R>,
    wait?: Duration.Input
  ) => Effect.Effect<CoreTesting.Retried<O | Stopped>, never, R>
}

/** A latch for `collector`, named in the stopped outcomes ("Irado", "Omrin", "Rd4's oracle"). */
export const makeLatch = (collector: string): Latch => {
  const state: { refused: boolean; status: Status } = { refused: false, status: 429 }
  const stopped = () => stoppedAfter(collector, state.status)
  const guard = <O extends string, R>(attempt: Effect.Effect<O, never, R>): Effect.Effect<O | Stopped, never, R> => {
    // The outcome that set the latch, kept for this lookup's own second try: the refused home still names its refusal.
    const own: { refusal?: O } = {}
    return Effect.suspend((): Effect.Effect<O | Stopped, never, R> =>
      own.refusal !== undefined
        ? Effect.succeed(own.refusal)
        : state.refused
        ? Effect.succeed(stopped())
        : Effect.tap(attempt, (outcome) =>
          Effect.sync(() => {
            if (isRefusal(outcome)) {
              state.refused = true
              state.status = statusOf(outcome)
              own.refusal = outcome
            }
          })))
  }
  return {
    refused: () => state.refused,
    stopped,
    guard,
    ask: <O extends string, R>(attempt: Effect.Effect<O, never, R>, wait?: Duration.Input) =>
      Effect.suspend((): Effect.Effect<CoreTesting.Retried<O | Stopped>, never, R> =>
        state.refused
          ? Effect.succeed({ outcome: stopped(), flaky: Option.none() })
          : CoreTesting.retryFailedOnce(guard(attempt), wait))
  }
}
