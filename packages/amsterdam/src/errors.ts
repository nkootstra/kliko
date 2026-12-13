/**
 * How a call to Amsterdam's data API can fail: the shared upstream failures
 * from `@kliko/core`'s `Upstream` (no body, URL or address is ever kept:
 * Amsterdam's error bodies echo the request URL, which holds the address),
 * plus Amsterdam's own `ApiKeyRefused`. They stay inside the SDK's raw
 * operations; the `WasteCollector` adapter maps them onto
 * `CollectorUnavailable` from `@kliko/core`. An address Amsterdam does not
 * know is `AddressNotFound` from `@kliko/core`, never one of these.
 */
import { Upstream } from "@kliko/core"
import type * as Duration from "effect/Duration"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

export const { issueOf, MAX_RETRY_AFTER, retryAfterSeconds, TransportError, UpstreamDecodeError, UpstreamHttpError } =
  Upstream
export type TransportError = Upstream.TransportError
export type UpstreamDecodeError = Upstream.UpstreamDecodeError
export type UpstreamHttpError = Upstream.UpstreamHttpError

/**
 * Amsterdam refused the API key (`{"message": "invalid API key"}`, or a 401
 * or 403), or wants one and none is configured. Never retried: asking again
 * gets the same answer. The key itself is never part of the error.
 */
export class ApiKeyRefused extends Schema.TaggedError<ApiKeyRefused>()("ApiKeyRefused", {
  operation: Schema.String,
  status: Schema.Number,
  keyConfigured: Schema.Boolean
}) {
  override get message(): string {
    return this.keyConfigured
      ? `${this.operation}: Amsterdam refused the API key (HTTP ${this.status}); check AMSTERDAM_API_KEY`
      : `${this.operation}: Amsterdam wants an API key (HTTP ${this.status}); set AMSTERDAM_API_KEY`
  }
}

/** Failures of any upstream call. */
export type UpstreamError = Upstream.UpstreamError | ApiKeyRefused

/** How long upstream asked to wait, if it did (`Upstream.retryAfter`). */
export const retryAfter = (error: UpstreamError): Option.Option<Duration.Duration> =>
  Match.valueTags(error, {
    UpstreamHttpError: Upstream.retryAfter,
    UpstreamDecodeError: Upstream.retryAfter,
    TransportError: Upstream.retryAfter,
    ApiKeyRefused: () => Option.none()
  })

/** Failures where asking again may succeed (`Upstream.isTransient`); a refused key never is. */
export const isTransient = (error: UpstreamError): boolean =>
  Match.valueTags(error, {
    UpstreamHttpError: Upstream.isTransient,
    UpstreamDecodeError: Upstream.isTransient,
    TransportError: Upstream.isTransient,
    ApiKeyRefused: () => false
  })

/** Whether to retry now (`Upstream.isRetryable`); a refused key never is. */
export const isRetryable = (error: UpstreamError): boolean =>
  Match.valueTags(error, {
    UpstreamHttpError: Upstream.isRetryable,
    UpstreamDecodeError: Upstream.isRetryable,
    TransportError: Upstream.isRetryable,
    ApiKeyRefused: () => false
  })
