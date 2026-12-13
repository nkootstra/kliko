/**
 * The retry policy for MijnAfvalwijzer calls: `Upstream.defaultPolicy` from
 * `@kliko/core` unless replaced. Only transient failures are retried
 * (`isRetryable`).
 *
 * The policy is a `Context.Reference` with a real default, read when the
 * `MijnAfvalwijzer` layer is built, so replace it under that layer:
 *
 * ```ts
 * MijnAfvalwijzer.layer.pipe(Layer.provide(Retry.layer(Retry.noRetries)))
 * ```
 */
import { Upstream } from "@kliko/core"
import * as Context from "effect/Context"
import * as Layer from "effect/Layer"

export type Policy = Upstream.Policy

export const { defaultPolicy, noRetries } = Upstream

export const Retry = Context.Reference<Policy>("@kliko/mijnafvalwijzer/Retry", {
  defaultValue: () => defaultPolicy
})

/** Replaces the retry policy for everything below it. */
export const layer = (policy: Policy): Layer.Layer<never> => Layer.succeed(Retry, policy)
