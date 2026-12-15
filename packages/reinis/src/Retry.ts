/**
 * The retry policy for Reinis calls: `Upstream.defaultPolicy` from `@kliko/core`
 * unless replaced. Only transient failures are retried (`isRetryable`).
 *
 * The policy is a `Context.Reference` with a real default, read when the
 * `Reinis` layer is built, so replace it under that layer:
 *
 * ```ts
 * Reinis.layer.pipe(Layer.provide(Retry.layer(Retry.noRetries)))
 * ```
 */
import { Upstream } from "@kliko/core"

export type Policy = Upstream.Policy

export const { defaultPolicy, noRetries } = Upstream

export const { layer, Retry } = Upstream.makeRetry("@kliko/reinis/Retry", defaultPolicy)
