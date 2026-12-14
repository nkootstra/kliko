/**
 * The retry policy for DeAfvalApp calls: `Upstream.defaultPolicy` from `@kliko/core`
 * unless replaced. Only transient failures are retried (`isRetryable`).
 *
 * The policy is a `Context.Reference` with a real default, read when the
 * `DeAfvalApp` layer is built, so replace it under that layer:
 *
 * ```ts
 * DeAfvalApp.layer.pipe(Layer.provide(Retry.layer(Retry.noRetries)))
 * ```
 */
import { Upstream } from "@kliko/core"

export type Policy = Upstream.Policy

export const { defaultPolicy, noRetries } = Upstream

/** The policy, read when the SDK's layer is built, and `layer`, which replaces it for everything below it. */
export const { layer, Retry } = Upstream.makeRetry("@kliko/deafvalapp/Retry", defaultPolicy)
