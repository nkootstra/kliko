/**
 * The retry policy for upstream calls.
 *
 * Only transient failures are retried (see `isRetryable`): network errors,
 * timeouts, HTTP 5xx, 408 and 429. A decode error, a 4xx or an empty answer
 * is an answer, and asking again gets the same answer. A `Retry-After` up to
 * `MAX_RETRY_AFTER` stretches the next delay; a longer one is not waited for.
 *
 * The policy is a `Context.Reference` with a real default, read when the
 * `MijnAfvalwijzer` layer is built, so replace it under that layer:
 *
 * ```ts
 * MijnAfvalwijzer.layer.pipe(Layer.provide(Retry.layer(Retry.noRetries)))
 * ```
 */
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Schedule from "effect/Schedule"
import { retryAfter, type UpstreamError } from "./errors.ts"

export type Policy = Schedule.Schedule<unknown, UpstreamError>

/**
 * Exponential backoff from 250 ms (×2), jittered to 80–120 %, at most three
 * retries; never shorter than the `Retry-After` upstream sent.
 */
export const defaultPolicy: Policy = Schedule.exponential("250 millis").pipe(
  Schedule.jittered,
  Schedule.upTo({ times: 3 }),
  Schedule.modifyDelay(({ input, duration }) =>
    Effect.succeed(
      Option.match(retryAfter(input), {
        onNone: () => duration,
        onSome: (wait) => Duration.max(duration, wait)
      })
    )
  )
)

/** Never retry. */
export const noRetries: Policy = Schedule.recurs(0)

export const Retry = Context.Reference<Policy>("@kliko/mijnafvalwijzer/Retry", {
  defaultValue: () => defaultPolicy
})

/** Replaces the retry policy for everything below it. */
export const layer = (policy: Policy): Layer.Layer<never> => Layer.succeed(Retry, policy)
