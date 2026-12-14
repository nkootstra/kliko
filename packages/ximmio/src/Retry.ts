/**
 * The retry policy for upstream calls.
 *
 * Only transient failures are retried (`isTransient`): network errors,
 * timeouts, HTTP 5xx, 408 and 429. A `status: false` reply, a decode error, a
 * 4xx or an unknown address is an answer, and asking again gets the same
 * answer. Unlike `Upstream.defaultPolicy` from `@kliko/core`, Ximmio's default
 * does not stretch a delay for `Retry-After`.
 *
 * The policy is a `Context.Reference` with a real default. It is read when the
 * `Ximmio` layer is built, so replace it under that layer:
 *
 * ```ts
 * Ximmio.layer.pipe(Layer.provide(Retry.layer(Retry.noRetries)))
 * ```
 */
import { Upstream } from "@kliko/core"
import * as Schedule from "effect/Schedule"
import type { UpstreamError } from "./errors.ts"

export type Policy = Upstream.Policy<UpstreamError>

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
export const noRetries: Policy = Upstream.noRetries

/** The policy, read when the SDK's layer is built, and `layer`, which replaces it for everything below it. */
export const { layer, Retry } = Upstream.makeRetry("@kliko/ximmio/Retry", defaultPolicy)
