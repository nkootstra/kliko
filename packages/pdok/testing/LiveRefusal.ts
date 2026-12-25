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
 * The same latch stops a run whose collector cannot be reached: after {@link UNREACHABLE_AFTER} lookups in a row that
 * fail on `network` or `timeout` (a home judged by its second try, a neighbour or own-answer lookup by its one), every
 * later lookup answers {@link unreachableAfter} without a request. Any other answer of the collector (a home, "not
 * found", an HTTP 500, an unreadable page, an oracle's failure) resets the count; PDOK's address register failing (`address register: …`)
 * or its locator is not the collector's and neither counts nor resets. A night the collector's host drops every packet then costs
 * three homes, not every test running to its limit (25 December 2026: Irado's 18 homes, 41 minutes). The stopped
 * outcome names `network` or `timeout`, so the nightly summary classes it as an outage (`scripts/live-signals.ts`).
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

/** How many lookups in a row must fail on `network` or `timeout` before the run stops. */
export const UNREACHABLE_AFTER = 3

/** The transport failures that count toward {@link UNREACHABLE_AFTER}. */
export type Unreachable = "network" | "timeout"

/**
 * Whether an outcome is PDOK's failure, not the collector's: its address register checking a "not found"
 * (`address register: …`, core's wording) or its locator finding the municipality (`failed:LocatorUnavailable`).
 */
export const isRegisterFailure = (outcome: string): boolean =>
  outcome.includes("address register: ") || outcome === "failed:LocatorUnavailable"

/**
 * The transport failure a collector's outcome names (`failed:network: …`, `failed:timeout: …`, `LiveOutcome.failed`),
 * if any. PDOK's address register (`address register: …`, core's wording) is not the collector.
 */
export const unreachableOf = (outcome: string): Unreachable | undefined => {
  const kind = /^failed:(network|timeout): /.exec(outcome)?.[1]
  return kind === undefined || isRegisterFailure(outcome) ? undefined : kind === "network" ? "network" : "timeout"
}

/** What every later lookup answers once {@link UNREACHABLE_AFTER} lookups in a row failed on `kind`: no request is made. */
export const unreachableAfter = (collector: string, kind: Unreachable) =>
  `failed:stopped: ${collector} unreachable: ${kind} on ${UNREACHABLE_AFTER} lookups in a row, so nothing more is asked` as const

/** What a lookup answers after a refusal, or once the collector is unreachable. */
export type Stopped = ReturnType<typeof stoppedAfter> | ReturnType<typeof unreachableAfter>

/** The status a refusing outcome names (its first `HTTP 403` or `HTTP 429`). */
const statusOf = (outcome: string): Status => (/\bHTTP (403|429)\b/.exec(outcome)?.[1] === "403" ? 403 : 429)

/**
 * A test file's latch: set by the collector's first 403 or 429, or by {@link UNREACHABLE_AFTER} lookups in a row that
 * failed on `network` or `timeout`; never cleared.
 */
export interface Latch {
  /** Whether the collector has refused a request (403 or 429) in this run. */
  readonly refused: () => boolean
  /** Whether nothing more is asked in this run: the collector refused a request, or could not be reached. */
  readonly halted: () => boolean
  /** What a lookup answers now that the run is halted. */
  readonly stopped: () => Stopped
  /**
   * One lookup: runs `attempt` unless the run is halted (then {@link stopped}, with no request); a refusal in its
   * outcome sets the latch, and its outcome counts toward {@link UNREACHABLE_AFTER} or resets the count.
   */
  readonly guard: <O extends string, R>(attempt: Effect.Effect<O, never, R>) => Effect.Effect<O | Stopped, never, R>
  /**
   * One home: asked under the latch, a failed one asked once more after `wait` and judged by its second answer
   * (`CoreTesting.retryFailedOnce`); the second answer counts toward {@link UNREACHABLE_AFTER} or resets the count.
   * Once the run is halted a home is stopped at once, with no second try and no wait.
   */
  readonly ask: <O extends string, R>(
    attempt: Effect.Effect<O, never, R>,
    wait?: Duration.Input
  ) => Effect.Effect<CoreTesting.Retried<O | Stopped>, never, R>
}

/** A latch for `collector`, named in the stopped outcomes ("Irado", "Omrin", "Rd4"). */
export const makeLatch = (collector: string): Latch => {
  const state: { refused: boolean; status: Status; inARow: number; unreachable?: Unreachable } = { refused: false, status: 429, inARow: 0 }
  const halted = () => state.refused || state.unreachable !== undefined
  const stopped = (): Stopped =>
    state.refused || state.unreachable === undefined ? stoppedAfter(collector, state.status) : unreachableAfter(collector, state.unreachable)
  /** One lookup's judged outcome: a transport failure counts, PDOK's register leaves the count alone, any other answer resets it. */
  const count = (outcome: string) => {
    if (halted()) return
    const kind = unreachableOf(outcome)
    if (kind !== undefined) {
      state.inARow += 1
      if (state.inARow >= UNREACHABLE_AFTER) state.unreachable = kind
    } else if (!isRegisterFailure(outcome)) state.inARow = 0
  }
  const guard = <O extends string, R>(attempt: Effect.Effect<O, never, R>): Effect.Effect<O | Stopped, never, R> => {
    // The outcome that set the latch, kept for this lookup's own second try: the refused home still names its refusal.
    const own: { refusal?: O } = {}
    return Effect.suspend((): Effect.Effect<O | Stopped, never, R> =>
      own.refusal !== undefined
        ? Effect.succeed(own.refusal)
        : halted()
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
    halted,
    stopped,
    guard: <O extends string, R>(attempt: Effect.Effect<O, never, R>) => Effect.tap(guard(attempt), (outcome) => Effect.sync(() => count(outcome))),
    ask: <O extends string, R>(attempt: Effect.Effect<O, never, R>, wait?: Duration.Input) =>
      Effect.suspend((): Effect.Effect<CoreTesting.Retried<O | Stopped>, never, R> =>
        halted()
          ? Effect.succeed({ outcome: stopped(), flaky: Option.none() })
          : Effect.tap(CoreTesting.retryFailedOnce(guard(attempt), wait), (retried) => Effect.sync(() => count(retried.outcome))))
  }
}

/**
 * One latch per key, made on first use and kept for the file: per host where one collector runs several (Opzet's
 * deployments), so a host that refuses or drops every packet is stopped while every other host keeps all its homes.
 * `name` names each latch's stopped outcomes (fixed words: a collector's id or its public hostname, never an address).
 */
export const makeLatches = (name: (key: string) => string): ((key: string) => Latch) => {
  const latches = new Map<string, Latch>()
  return (key) => {
    const known = latches.get(key)
    if (known !== undefined) return known
    const made = makeLatch(name(key))
    latches.set(key, made)
    return made
  }
}
