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
 * Since 25 December the same latch stops a run that cannot reach 21south: after {@link UNREACHABLE_AFTER} lookups in a
 * row that fail on `network` or `timeout`, every later lookup answers {@link unreachableAfter} without a request, so a
 * night the data API or Google's sign-in hosts drop every packet costs three lookups, not every test running to its
 * limit. A lookup that sent 21south nothing (the SDK replaying a failed sign-in through its one-minute cooldown) neither
 * counts nor resets ({@link makeLatch}). The missed-units diagnostic asks through its own client, which is not counted:
 * its lookups are stopped once the run is halted, and set the latch with a 403 or 429, but never count or reset.
 *
 * Fixed words only, never an address: an outcome here is already a tag or fixed wording.
 */
import { Testing as CoreTesting } from "@kliko/core"
import { LiveRefusal } from "@kliko/pdok/testing"
import type * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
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

/** What a lookup answers after a refusal by `status`, or once 21south could not be reached. */
export type Stopped = ReturnType<typeof stoppedAfter> | ReturnType<typeof unreachableAfter>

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

/**
 * What every later lookup answers once {@link UNREACHABLE_AFTER} lookups in a row could not reach 21south (`network` or
 * `timeout`): no request is made. The shared wording (`LiveRefusal.unreachableAfter`), so the nightly summary classes the
 * night as an outage (`scripts/live-signals.ts`).
 */
export const unreachableAfter = (kind: LiveRefusal.Unreachable) => LiveRefusal.unreachableAfter("21south", kind)

/** How many lookups in a row must fail to reach 21south before the run stops: the shared limit. */
export const { UNREACHABLE_AFTER } = LiveRefusal

/**
 * The transport failure an outcome or verdict names, if any: a home's `failed:network: …` or `failed:timeout: …`
 * (`LiveOutcome.failed`, read by `LiveRefusal.unreachableOf`), or a neighbour's or own-answer lookup's
 * `CollectorUnavailable (<operation>: network)` or `(<operation>: timeout)` (`neighbourVerdict`'s wording).
 */
export const unreachableOf = (outcome: string): LiveRefusal.Unreachable | undefined => {
  const verdict = /^CollectorUnavailable \(\w+: (network|timeout)\)$/.exec(outcome)?.[1]
  return verdict === "network" ? "network" : verdict === "timeout" ? "timeout" : LiveRefusal.unreachableOf(outcome)
}

/** The run's latch: set by the first 403 or 429, or by {@link UNREACHABLE_AFTER} lookups in a row that could not reach 21south; never cleared. */
export interface Latch {
  /** Whether 21south has refused a request in this run. */
  readonly refused: () => boolean
  /** Whether nothing more is asked in this run: 21south refused a request, or could not be reached. */
  readonly halted: () => boolean
  /** What a lookup answers now that the run is halted: {@link stoppedAfter} its status, or {@link unreachableAfter}. */
  readonly stopped: () => Stopped
  /**
   * One lookup (a neighbour, an own answer, a diagnostic): runs `attempt` unless the run is halted (then {@link stopped},
   * with no request); a refusal in its outcome sets the latch, and its outcome counts toward {@link UNREACHABLE_AFTER}.
   */
  readonly guard: <O extends string, R>(attempt: Effect.Effect<O, never, R>) => Effect.Effect<O | Stopped, never, R>
  /**
   * One home: asked under the latch, a failed one asked once more after `wait` and judged by its second answer
   * (`CoreTesting.retryFailedOnce`), which counts toward {@link UNREACHABLE_AFTER}. Once the run is halted a home is
   * stopped at once, with no second try and no wait.
   */
  readonly ask: <O extends string, R>(
    attempt: Effect.Effect<O, never, R>,
    wait: Duration.Input
  ) => Effect.Effect<CoreTesting.Retried<O | Stopped>, never, R>
}

/**
 * The run's latch. `requests`, when given, counts the requests the SDK has sent to 21south so far ({@link makeRequests}):
 * a lookup (a home: both its tries) that sent none neither counts toward {@link UNREACHABLE_AFTER} nor resets the count.
 * That is the SDK replaying a failed sign-in through its cooldown (`operations/token.ts`, `COOLDOWN`: a minute, about
 * ten homes at `PACE`) with the same wording and no request: one failed sign-in is one lookup that could not reach
 * 21south, not ten, and the homes in its cooldown do not hide the next one either. A sign-in host that stays down is
 * met again after each cooldown, so the third failed sign-in in a row stops the run. Without `requests` every lookup
 * counts, as `LiveRefusal`'s latch does.
 *
 * Any other answer (a home, "not found", an HTTP 500, an unreadable answer, the portal's failure) resets the count; PDOK's
 * address register failing (`LiveRefusal.isRegisterFailure`) neither counts nor resets. One lookup at a time: the
 * live test asks 21south nothing in parallel.
 */
export const makeLatch = (requests?: () => number): Latch => {
  const state: { refused: boolean; status: RefusedStatus; inARow: number; unreachable?: LiveRefusal.Unreachable } = {
    refused: false,
    status: 429,
    inARow: 0
  }
  const halted = () => state.refused || state.unreachable !== undefined
  const stopped = (): Stopped =>
    state.refused || state.unreachable === undefined ? stoppedAfter(state.status) : unreachableAfter(state.unreachable)
  /** The judged outcome of a lookup that began when the SDK had sent `before` requests. */
  const count = (outcome: string, before: number) => {
    if (halted() || (requests !== undefined && requests() === before)) return
    const kind = unreachableOf(outcome)
    if (kind !== undefined) {
      state.inARow += 1
      if (state.inARow >= UNREACHABLE_AFTER) state.unreachable = kind
    } else if (!LiveRefusal.isRegisterFailure(outcome)) state.inARow = 0
  }
  const once = <O extends string, R>(attempt: Effect.Effect<O, never, R>): Effect.Effect<O | Stopped, never, R> => {
    // The outcome that set the latch, kept for this lookup's own second try: the refused home still says HTTP 429.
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
    guard: <O extends string, R>(attempt: Effect.Effect<O, never, R>) => {
      // One `once` for the lookup, so asked again (`retryFailedOnce`) a refused lookup still answers its own refusal.
      const lookup = once(attempt)
      return Effect.suspend(() => {
        const before = requests?.() ?? 0
        return Effect.tap(lookup, (outcome) => Effect.sync(() => count(outcome, before)))
      })
    },
    ask: <O extends string, R>(attempt: Effect.Effect<O, never, R>, wait: Duration.Input) =>
      Effect.suspend((): Effect.Effect<CoreTesting.Retried<O | Stopped>, never, R> => {
        if (halted()) return Effect.succeed({ outcome: stopped(), flaky: Option.none() })
        const before = requests?.() ?? 0
        return Effect.tap(CoreTesting.retryFailedOnce(once(attempt), wait), (retried) => Effect.sync(() => count(retried.outcome, before)))
      })
  }
}

/** The requests the SDK has sent to 21south (its data API and Google's sign-in hosts), counted for {@link makeLatch}. */
export interface Requests {
  readonly count: () => number
  /** `client`, counting every request sent through it: a pass-through, nothing else is changed. */
  readonly client: (client: HttpClient.HttpClient) => HttpClient.HttpClient
  /** `base`'s client, counted ({@link client}): give it to the SDK's layer only, so PDOK and the portal are not counted. */
  readonly layer: <E, R>(base: Layer.Layer<HttpClient.HttpClient, E, R>) => Layer.Layer<HttpClient.HttpClient, E, R>
}

export const makeRequests = (): Requests => {
  const state = { count: 0 }
  // Counted where the request is sent: after the SDK has set its URL, headers and timeout, once per attempt.
  const client = (inner: HttpClient.HttpClient): HttpClient.HttpClient =>
    HttpClient.transform(inner, (send) => Effect.andThen(Effect.sync(() => void (state.count += 1)), send))
  return {
    count: () => state.count,
    client,
    layer: <E, R>(base: Layer.Layer<HttpClient.HttpClient, E, R>): Layer.Layer<HttpClient.HttpClient, E, R> =>
      Layer.effect(HttpClient.HttpClient, Effect.map(HttpClient.HttpClient, client)).pipe(Layer.provide(base))
  }
}

/**
 * The live run's loop over its homes: each asked under the latch, a failed one asked once more after `pace` and judged
 * by its second answer (`CoreTesting.retryFailedOnce`), and `pace` after each while 21south answers. After a refusal
 * nothing more is asked: the refused home's second try answers its own refusal after one pace, without a request, and
 * every later home is stopped at once ({@link stoppedAfter}), with no second try and no wait (until 25 December each still waited a
 * pace for a second try that asked nothing). The same once the run cannot reach 21south ({@link unreachableAfter}).
 * Each home counts once, by its second answer, toward {@link UNREACHABLE_AFTER} (`Latch.ask`). `live.test.ts` and the
 * offline rehearsals call this one loop.
 */
export const askEach = <A, O extends string, R>(
  latch: Latch,
  homes: Iterable<A>,
  attempt: (home: A) => Effect.Effect<O, never, R>,
  pace: Duration.Input
): Effect.Effect<Array<CoreTesting.Retried<O | Stopped>>, never, R> =>
  Effect.forEach(homes, (home) =>
    Effect.suspend((): Effect.Effect<CoreTesting.Retried<O | Stopped>, never, R> =>
      latch.halted()
        ? Effect.succeed({ outcome: latch.stopped(), flaky: Option.none() })
        : latch.ask(attempt(home), pace).pipe(
          Effect.tap(() => latch.halted() ? Effect.void : Effect.sleep(pace))
        )
    ))
