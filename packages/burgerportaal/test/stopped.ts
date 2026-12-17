/**
 * A live sample that stops before it is judged (an error, or running out of time) writes its report
 * line first, naming why in fixed words: an error's tag, `timeout`, `interrupted` or `defect`, never a
 * message or a value (they can hold an address). On 17 December 2026 (run 50025181478) Zeist's
 * letter units failed with no report line at all, so the nightly summary could not say why.
 */
import * as Cause from "effect/Cause"
import type * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

/** The sample ran past its own limit, set just inside the test's timeout so the line is written first. */
export class SampleTimeout extends Schema.TaggedError<SampleTimeout>()("SampleTimeout", {}) {}

const tagOf = (error: unknown): string =>
  typeof error === "object" && error !== null && "_tag" in error && typeof error._tag === "string" ? error._tag : "error"

/** Why a sample stopped, in fixed words. */
export const stoppedReason = <E>(cause: Cause.Cause<E>): string =>
  Option.match(Cause.findErrorOption(cause), {
    onSome: (error) => error instanceof SampleTimeout ? "timeout" : tagOf(error),
    onNone: () => Cause.hasInterrupts(cause) ? "interrupted" : "defect"
  })

/** Runs a sample under `limit`; if it stops, `write` gets the reason before the failure goes on. */
export const reportIfStopped = <A, E, R>(
  sample: Effect.Effect<A, E, R>,
  limit: Duration.Input,
  write: (reason: string) => void
): Effect.Effect<A, E | SampleTimeout, R> =>
  sample.pipe(
    Effect.timeoutOrElse({ duration: limit, orElse: () => Effect.fail(new SampleTimeout()) }),
    Effect.tapCause((cause) => Effect.sync(() => write(stoppedReason(cause))))
  )
