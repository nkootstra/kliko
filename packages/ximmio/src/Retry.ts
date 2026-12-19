/**
 * The retry policy for upstream calls.
 *
 * Only failures that may pass are retried, and only when Ximmio did not ask
 * for a longer wait than a request can take (`isRetryable`): network errors,
 * timeouts, HTTP 5xx, 408 and 429, with a `Retry-After` of at most
 * `Upstream.MAX_RETRY_AFTER`, and Ximmio's code 164 ("the company code is
 * unknown"), which for a registered tenant is an outage (see `isTransient`). A longer `Retry-After` fails at once with its
 * transient error: Ximmio's hosts serve many tenants, and asking again sooner
 * than they asked does not help. Any other `status: false` reply, a decode
 * error, a 4xx or an unknown address is an answer, and asking again gets the
 * same answer.
 *
 * The default is `Upstream.makePolicy` from `@kliko/core`: never shorter than
 * the `Retry-After` Ximmio sent.
 *
 * The policy is a `Context.Reference` with a real default. It is read when the
 * `Ximmio` layer is built, so replace it under that layer:
 *
 * ```ts
 * Ximmio.layer.pipe(Layer.provide(Retry.layer(Retry.noRetries)))
 * ```
 */
import { Upstream } from "@kliko/core"
import { retryAfter, type UpstreamError } from "./errors.ts"

export type Policy = Upstream.Policy<UpstreamError>

/**
 * Exponential backoff from 250 ms (×2), jittered to 80–120 %, at most three
 * retries: about 0.25 s, 0.5 s and 1 s, each stretched to the `Retry-After`
 * Ximmio sent (at most 3 s, see above). Short on purpose; a Worker request
 * should not hang on a slow upstream.
 */
export const defaultPolicy: Policy = Upstream.makePolicy(retryAfter)

/** Never retry. */
export const noRetries: Policy = Upstream.noRetries

/** The policy, read when the SDK's layer is built, and `layer`, which replaces it for everything below it. */
export const { layer, Retry } = Upstream.makeRetry("@kliko/ximmio/Retry", defaultPolicy)
