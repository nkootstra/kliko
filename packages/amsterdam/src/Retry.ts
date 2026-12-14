/**
 * The retry policy for upstream calls.
 *
 * Only transient failures are retried (see `isRetryable`): network errors,
 * timeouts, HTTP 5xx, 408 and 429. A decode error, a 4xx or an empty answer
 * is an answer, and asking again gets the same answer. A `Retry-After` up to
 * `MAX_RETRY_AFTER` stretches the next delay; a longer one is not waited for.
 *
 * The default is `Upstream.makePolicy` from `@kliko/core` over this SDK's
 * failures, whose input also takes `ApiKeyRefused` (never retried).
 *
 * The policy is a `Context.Reference` with a real default, read when the
 * `Amsterdam` layer is built, so replace it under that layer:
 *
 * ```ts
 * Amsterdam.layer.pipe(Layer.provide(Retry.layer(Retry.noRetries)))
 * ```
 */
import { Upstream } from "@kliko/core"
import { retryAfter, type UpstreamError } from "./errors.ts"

export type Policy = Upstream.Policy<UpstreamError>

/**
 * `Upstream.makePolicy` over Amsterdam's failures: exponential backoff from
 * 250 ms (×2), jittered to 80–120 %, at most three retries; never shorter
 * than the `Retry-After` upstream sent. A refused key asks for no wait.
 */
export const defaultPolicy: Policy = Upstream.makePolicy(retryAfter)

/** Never retry. */
export const noRetries: Policy = Upstream.noRetries

/** The policy, read when the SDK's layer is built, and `layer`, which replaces it for everything below it. */
export const { layer, Retry } = Upstream.makeRetry("@kliko/amsterdam/Retry", defaultPolicy)
