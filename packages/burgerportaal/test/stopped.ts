/**
 * A live sample that stops before it is judged (an error, or running out of time) writes its report
 * line first, naming why in fixed words: an error's tag (with PDOK's status when it refused a draw), `timeout`, `interrupted` or `defect`, never a
 * message or a value (they can hold an address). On 17 December 2026 (run 50025181478) Zeist's
 * letter units failed with no report line at all, so the nightly summary could not say why.
 */
import * as Cause from "effect/Cause"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { LiveSample } from "@kliko/pdok/testing"

/** A live test's timeout for a sample of `samples` homes: about four API requests and eight to the portal each, a second apart at least. */
export const timeoutFor = (samples: number): number => 120_000 + samples * 45_000

/** How long before the test's timeout a stopped sample's line must be written. */
export const MARGIN = 15_000

/** A sample's own limit: one deadline over its whole body, `MARGIN` inside its test's timeout. */
export const sampleLimit = (samples: number): number => timeoutFor(samples) - MARGIN

/** The sample ran past its own limit, set just inside the test's timeout so the line is written first. */
export class SampleTimeout extends Schema.TaggedError<SampleTimeout>()("SampleTimeout", {}) {}


/** Why a sample stopped, in fixed words. */
export const stoppedReason = <E>(cause: Cause.Cause<E>): string =>
  Option.match(Cause.findErrorOption(cause), {
    // PDOK refusing a draw keeps its status (`SampleShort HTTP 429`), so the summary shows the refusal.
    onSome: (error) => error instanceof SampleTimeout ? "timeout" : LiveSample.failureTag(error),
    onNone: () => Cause.hasInterrupts(cause) ? "interrupted" : "defect"
  })

/**
 * Runs a sample under one deadline, `limit` milliseconds; if it stops (a failure, the deadline, an
 * interruption or a defect), `write` gets the reason before the failure goes on. `onError` runs it on
 * an interruption too, which `tapCause` would skip.
 */
export const reportIfStopped = <A, E, R>(
  sample: Effect.Effect<A, E, R>,
  limit: number,
  write: (reason: string) => void
): Effect.Effect<A, E | SampleTimeout, R> =>
  sample.pipe(
    Effect.timeoutOrElse({ duration: Duration.millis(limit), orElse: () => Effect.fail(new SampleTimeout()) }),
    Effect.onError((cause) => Effect.sync(() => write(stoppedReason(cause))))
  )
