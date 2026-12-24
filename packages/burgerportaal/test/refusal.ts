/**
 * The live test stops asking 21south at its first refusal (HTTP 429). Until 24 December 2026 a refused home was asked
 * again after `PACE` (`retryFailedOnce`), and every later home, neighbour and diagnostic lookup went on at the same
 * pace, into the limit: on 17 December 9 of 60 Nijkerk homes were refused, each twice, and on 24 December a probe met a
 * 429 from the data API after 10 homes at 3-second pauses. Once a home's outcome (or a neighbour's verdict) says HTTP 429, from
 * the data API or the portal, nothing after it is asked: the refused lookup's second try answers its own 429 again,
 * and each later home, neighbour and own-answer lookup answers {@link STOPPED}, without a request, so it fails, never
 * passes. The missed-units diagnostic is guarded the same way, and its own 429 sets the latch too
 * ({@link diagnosticRefusal}); the opt-in shapes pass (`KLIKO_LIVE_SHAPES=1`) is not guarded. The SDK's own retries of one request (`Upstream`'s
 * policy, at most three, never sooner than a `Retry-After`) are production behaviour and stay as they are.
 *
 * Fixed words only, never an address: an outcome here is already a tag or fixed wording.
 */
import * as Effect from "effect/Effect"
import { isRateLimitedDefect } from "./rows.ts"

/**
 * Whether an outcome or verdict, in fixed words, says 21south answered HTTP 429 (its data API or its portal). PDOK's
 * address register refusing (`address register: HTTP 429`, core's wording) is not 21south's: PDOK draws stop on
 * their own (`LiveSample.isRefused`).
 */
export const isRateLimited = (outcome: string): boolean => /\bHTTP 429\b/.test(outcome) && !outcome.includes("address register: ")

/** What every home, neighbour and diagnostic lookup answers once 21south has refused one: no request is made. */
export const STOPPED = "failed:stopped: 21south answered HTTP 429 earlier in this run, so nothing more is asked"

/** What a diagnostic lookup that 21south refused reads as: HTTP 429 in fixed words, so the latch is set. */
export const DIAGNOSTIC_REFUSED = "failed:the data API answered HTTP 429 to a diagnostic lookup"

/**
 * A diagnostic lookup (`rows.ts`) stops at a 429 with a defect of its own wording, before any retry. Read here as
 * {@link DIAGNOSTIC_REFUSED}, so a guarded lookup sets the latch and nothing after it is asked; any other defect stays one.
 */
export const diagnosticRefusal = <R>(lookup: Effect.Effect<string, never, R>): Effect.Effect<string, never, R> =>
  Effect.catchDefect(lookup, (defect) => isRateLimitedDefect(defect) ? Effect.succeed(DIAGNOSTIC_REFUSED) : Effect.die(defect))

/** The run's refusal latch: set by the first 429, never cleared. */
export interface Latch {
  /** Whether 21south has refused a request in this run. */
  readonly refused: () => boolean
  /** Runs `attempt` unless 21south refused earlier (then {@link STOPPED}, with no request); a 429 in its outcome sets the latch. */
  readonly guard: <O extends string, R>(attempt: Effect.Effect<O, never, R>) => Effect.Effect<O | typeof STOPPED, never, R>
}

export const makeLatch = (): Latch => {
  const state = { refused: false }
  return {
    refused: () => state.refused,
    guard: <O extends string, R>(attempt: Effect.Effect<O, never, R>): Effect.Effect<O | typeof STOPPED, never, R> => {
      // The outcome that set the latch, kept for this lookup's own second try: the refused home still says HTTP 429.
      const own: { refusal?: O } = {}
      return Effect.suspend((): Effect.Effect<O | typeof STOPPED, never, R> =>
        own.refusal !== undefined
          ? Effect.succeed(own.refusal)
          : state.refused
          ? Effect.succeed(STOPPED)
          : Effect.tap(attempt, (outcome) =>
            Effect.sync(() => {
              if (isRateLimited(outcome)) {
                state.refused = true
                own.refusal = outcome
              }
            })))
    }
  }
}
