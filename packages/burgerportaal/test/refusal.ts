/**
 * The live test stops asking 21south at its first refusal (HTTP 403 or 429, the statuses PDOK's draws stop at too:
 * `LiveSample.REFUSED_STATUSES`). Until 24 December 2026 a refused home was asked
 * again after `PACE` (`retryFailedOnce`), and every later home, neighbour and diagnostic lookup went on at the same
 * pace, into the limit: on 17 December 9 of 60 Nijkerk homes were refused, each twice, and on 24 December a probe met a
 * 429 from the data API after 10 homes at 3-second pauses. Until 25 December only a 429 stopped it, so a 403 (a block,
 * or a refused key) was asked again and every later home went on into it. Once a home's outcome (or a neighbour's
 * verdict) says HTTP 403 or 429, from the data API, its token service or the portal, nothing after it is asked: the refused lookup's second try answers its own 429 again,
 * and each later home, neighbour and own-answer lookup answers {@link stoppedAfter} that status, without a request, so it fails, never
 * passes. The missed-units diagnostic is guarded the same way, and its own 403 or 429 sets the latch too
 * ({@link diagnosticRefusal}); the opt-in shapes pass (`KLIKO_LIVE_SHAPES=1`) is not guarded. The SDK's own retries of one request (`Upstream`'s
 * policy, at most three, never sooner than a `Retry-After`) are production behaviour and stay as they are.
 *
 * Fixed words only, never an address: an outcome here is already a tag or fixed wording.
 */
import { Testing as CoreTesting } from "@kliko/core"
import type * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import { refusedStatusOf } from "./rows.ts"

/**
 * Whether an outcome or verdict, in fixed words, says 21south refused a request with HTTP 403 or 429 (its data API,
 * its token service or its portal). PDOK's address register refusing (`address register: HTTP 429`, core's wording)
 * is not 21south's: PDOK draws stop on their own (`LiveSample.isRefused`).
 */
export const isRefusal = (outcome: string): boolean => /\bHTTP (403|429)\b/.test(outcome) && !outcome.includes("address register: ")

/**
 * What every home, neighbour and diagnostic lookup answers once 21south has refused one: no request is made. It names
 * the status that stopped the run, so the nightly summary counts a 429 night's stopped homes as 429 and a 403 night's
 * as 403 (`scripts/live-signals.ts` reads the first `HTTP <status>`).
 */
export const stoppedAfter = (status: RefusedStatus) =>
  `failed:stopped: 21south answered HTTP ${status} earlier in this run, so nothing more is asked` as const

/** The statuses that stop the run. */
export type RefusedStatus = 403 | 429

/** What a lookup answers after a refusal by `status`. */
export type Stopped = ReturnType<typeof stoppedAfter>

/** The status a refusing outcome names (its first `HTTP 403` or `HTTP 429`). */
const statusOf = (outcome: string): RefusedStatus => (/\bHTTP (403|429)\b/.exec(outcome)?.[1] === "403" ? 403 : 429)

/** What a diagnostic lookup that 21south refused reads as: the status in fixed words, so the latch is set. */
export const diagnosticRefused = (status: RefusedStatus) => `failed:the data API answered HTTP ${status} to a diagnostic lookup`

/**
 * A diagnostic lookup (`rows.ts`) stops at a 403 or 429 with a defect of its own wording, before any retry. Read here
 * as {@link diagnosticRefused}, so a guarded lookup sets the latch and nothing after it is asked; any other defect
 * stays one.
 */
export const diagnosticRefusal = <R>(lookup: Effect.Effect<string, never, R>): Effect.Effect<string, never, R> =>
  Effect.catchDefect(lookup, (defect) => {
    const status = refusedStatusOf(defect)
    return status === undefined ? Effect.die(defect) : Effect.succeed(diagnosticRefused(status))
  })

/** The run's refusal latch: set by the first 403 or 429, never cleared. */
export interface Latch {
  /** Whether 21south has refused a request in this run. */
  readonly refused: () => boolean
  /** What a lookup answers now that 21south has refused one ({@link stoppedAfter} its status); 429's before any refusal. */
  readonly stopped: () => Stopped
  /** Runs `attempt` unless 21south refused earlier (then {@link stopped}, with no request); a refusal in its outcome sets the latch. */
  readonly guard: <O extends string, R>(attempt: Effect.Effect<O, never, R>) => Effect.Effect<O | Stopped, never, R>
}

export const makeLatch = (): Latch => {
  const state: { refused: boolean; status: RefusedStatus } = { refused: false, status: 429 }
  return {
    refused: () => state.refused,
    stopped: () => stoppedAfter(state.status),
    guard: <O extends string, R>(attempt: Effect.Effect<O, never, R>): Effect.Effect<O | Stopped, never, R> => {
      // The outcome that set the latch, kept for this lookup's own second try: the refused home still says HTTP 429.
      const own: { refusal?: O } = {}
      return Effect.suspend((): Effect.Effect<O | Stopped, never, R> =>
        own.refusal !== undefined
          ? Effect.succeed(own.refusal)
          : state.refused
          ? Effect.succeed(stoppedAfter(state.status))
          : Effect.tap(attempt, (outcome) =>
            Effect.sync(() => {
              if (isRefusal(outcome)) {
                state.refused = true
                state.status = statusOf(outcome)
                own.refusal = outcome
              }
            })))
    }
  }
}

/**
 * The live run's loop over its homes: each asked under the latch, a failed one asked once more after `pace` and judged
 * by its second answer (`CoreTesting.retryFailedOnce`), and `pace` after each while 21south answers. After a refusal
 * nothing more is asked: the refused home's second try answers its own refusal after one pace, without a request, and
 * every later home is stopped at once ({@link stoppedAfter}), with no second try and no wait (until 25 December each still waited a
 * pace for a second try that asked nothing). `live.test.ts` and the offline rehearsals call this one loop.
 */
export const askEach = <A, O extends string, R>(
  latch: Latch,
  homes: Iterable<A>,
  attempt: (home: A) => Effect.Effect<O, never, R>,
  pace: Duration.Input
): Effect.Effect<Array<CoreTesting.Retried<O | Stopped>>, never, R> =>
  Effect.forEach(homes, (home) =>
    Effect.suspend((): Effect.Effect<CoreTesting.Retried<O | Stopped>, never, R> =>
      latch.refused()
        ? Effect.succeed({ outcome: latch.stopped(), flaky: Option.none() })
        : CoreTesting.retryFailedOnce(latch.guard(attempt(home)), pace).pipe(
          Effect.tap(() => latch.refused() ? Effect.void : Effect.sleep(pace))
        )
    ))
