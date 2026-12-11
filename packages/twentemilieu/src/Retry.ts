/**
 * The retry policy for upstream calls.
 *
 * Only transient failures are retried: network errors, timeouts, HTTP 5xx,
 * 408 and 429. A `status: false` reply, a decode error, a 4xx or an unknown
 * address is an answer, and asking again gets the same answer.
 *
 * The policy is a `Context.Reference` with a real default. It is read when the
 * `TwenteMilieu` layer is built, so replace it under that layer:
 *
 * ```ts
 * TwenteMilieu.layer.pipe(Layer.provide(Retry.layer(Retry.noRetries)))
 * ```
 */
import * as Context from "effect/Context"
import * as Layer from "effect/Layer"
import * as Schedule from "effect/Schedule"
import type { UpstreamError } from "./errors.ts"

export type Policy = Schedule.Schedule<unknown, UpstreamError>

/**
 * Exponential backoff from 250 ms (×2), jittered to 80–120 %, at most three
 * retries: about 0.25 s, 0.5 s and 1 s. Short on purpose; a Worker request
 * should not hang on a slow upstream.
 */
export const defaultPolicy: Policy = Schedule.exponential("250 millis").pipe(
  Schedule.jittered,
  Schedule.upTo({ times: 3 })
)

/** Never retry. */
export const noRetries: Policy = Schedule.recurs(0)

export const Retry = Context.Reference<Policy>("@kliko/twentemilieu/Retry", {
  defaultValue: () => defaultPolicy
})

/** Replaces the retry policy for everything below it. */
export const layer = (policy: Policy): Layer.Layer<never> => Layer.succeed(Retry, policy)
