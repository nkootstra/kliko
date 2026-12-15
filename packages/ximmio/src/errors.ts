/**
 * How a call to Ximmio can fail: the shared upstream failures from
 * `@kliko/core`'s `Upstream` (no body, URL or address is ever kept), plus
 * Ximmio's own `UpstreamRejected`. They stay inside the SDK's raw operations;
 * the `WasteCollector` adapter maps them onto `CollectorUnavailable` from
 * `@kliko/core`. Address and input errors come from `@kliko/core` directly.
 */
import { Upstream } from "@kliko/core"
import type * as Duration from "effect/Duration"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

export const { issueOf, TransportError, UpstreamDecodeError, UpstreamHttpError } = Upstream
export type TransportError = Upstream.TransportError
export type UpstreamDecodeError = Upstream.UpstreamDecodeError
export type UpstreamHttpError = Upstream.UpstreamHttpError

/**
 * Upstream answered `status: false`. Upstream sends no description, so
 * `meaning` is the SDK's reading of the codes observed live:
 * 102 missing parameter, 103 invalid date, 163 malformed body,
 * 164 unknown company code.
 */
export class UpstreamRejected extends Schema.TaggedError<UpstreamRejected>()("UpstreamRejected", {
  operation: Schema.String,
  messageCode: Schema.Number,
  description: Schema.NullOr(Schema.String),
  meaning: Schema.String
}) {
  override get message(): string {
    return `${this.operation} was rejected by Ximmio (code ${this.messageCode}: ${this.description ?? this.meaning})`
  }
}

/** Failures of any upstream call. */
export type UpstreamError = Upstream.UpstreamError | UpstreamRejected

/**
 * Failures worth retrying: the next attempt may succeed (`Upstream.isTransient`);
 * a `status: false` reply never is.
 */
export const isTransient = (error: UpstreamError): boolean =>
  Match.valueTags(error, {
    TransportError: Upstream.isTransient,
    UpstreamHttpError: Upstream.isTransient,
    UpstreamDecodeError: Upstream.isTransient,
    UpstreamRejected: () => false
  })

/** How long upstream asked to wait (`Upstream.retryAfter`); a `status: false` reply asks nothing. */
export const retryAfter = (error: UpstreamError): Option.Option<Duration.Duration> =>
  Match.valueTags(error, {
    TransportError: Upstream.retryAfter,
    UpstreamHttpError: Upstream.retryAfter,
    UpstreamDecodeError: Upstream.retryAfter,
    UpstreamRejected: () => Option.none()
  })

/**
 * Whether to retry now (`Upstream.isRetryable`): transient, and upstream did not
 * ask to wait longer than a request can take. A `status: false` reply never is.
 */
export const isRetryable = (error: UpstreamError): boolean =>
  Match.valueTags(error, {
    TransportError: Upstream.isRetryable,
    UpstreamHttpError: Upstream.isRetryable,
    UpstreamDecodeError: Upstream.isRetryable,
    UpstreamRejected: () => false
  })

/** Readable meaning of an upstream `messageCode` with `status: false`. */
export const describeMessageCode = (code: number): string =>
  Match.value(code).pipe(
    Match.when(102, () => "a required parameter is missing"),
    Match.when(103, () => "a date is not formatted as YYYY-MM-DD"),
    Match.when(163, () => "the request body is malformed"),
    Match.when(164, () => "the company code is unknown"),
    Match.orElse(() => "unknown upstream error")
  )
