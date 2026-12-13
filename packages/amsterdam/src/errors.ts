/**
 * How a call to Amsterdam's data API can fail. These stay inside the SDK's
 * raw operations; the `WasteCollector` adapter maps them onto
 * `CollectorUnavailable` from `@kliko/core`. An address Amsterdam does not
 * know is `AddressNotFound` from `@kliko/core`, never one of these.
 */
import * as Duration from "effect/Duration"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

/**
 * An HTTP status the SDK does not expect, including any redirect (the SDK
 * never follows one). No body is kept: Amsterdam's error bodies echo the
 * request URL, which holds the address. `retryAfterSeconds` is the
 * `Retry-After` header, when it was a number.
 */
export class UpstreamHttpError extends Schema.TaggedError<UpstreamHttpError>()("UpstreamHttpError", {
  operation: Schema.String,
  status: Schema.Number,
  retryAfterSeconds: Schema.NullOr(Schema.Number)
}) {
  override get message(): string {
    return `${this.operation} failed with HTTP ${this.status}`
  }
}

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

/**
 * The response was not what the SDK knows: not JSON, a field missing, more
 * pages than an address can have, or an answer about another address.
 * `issue` says where without quoting values; there is no payload, because a
 * response names the address.
 */
export class UpstreamDecodeError extends Schema.TaggedError<UpstreamDecodeError>()("UpstreamDecodeError", {
  operation: Schema.String,
  issue: Schema.String
}) {
  override get message(): string {
    return `${this.operation} returned a response the SDK could not read: ${this.issue}`
  }
}

/** The request never produced a response: network failure or timeout. */
export class TransportError extends Schema.TaggedError<TransportError>()("TransportError", {
  operation: Schema.String,
  reason: Schema.Literals(["network", "timeout"]),
  detail: Schema.String
}) {
  override get message(): string {
    return `${this.operation} could not reach Amsterdam's data API (${this.reason}): ${this.detail}`
  }
}

/** Failures of any upstream call. */
export type UpstreamError = UpstreamHttpError | ApiKeyRefused | UpstreamDecodeError | TransportError

/** The longest `Retry-After` the SDK waits for: a Worker request should not hang. */
export const MAX_RETRY_AFTER: Duration.Duration = Duration.seconds(3)

/** How long upstream asked to wait, if it did. */
export const retryAfter = (error: UpstreamError): Option.Option<Duration.Duration> =>
  Match.valueTags(error, {
    UpstreamHttpError: ({ retryAfterSeconds }) =>
      retryAfterSeconds === null ? Option.none() : Option.some(Duration.seconds(retryAfterSeconds)),
    ApiKeyRefused: () => Option.none(),
    UpstreamDecodeError: () => Option.none(),
    TransportError: () => Option.none()
  })

/** Failures where asking again may succeed: network errors, timeouts, 5xx, 408 and 429. */
export const isTransient = (error: UpstreamError): boolean =>
  Match.valueTags(error, {
    TransportError: () => true,
    UpstreamHttpError: ({ status }) => status >= 500 || status === 408 || status === 429,
    ApiKeyRefused: () => false,
    UpstreamDecodeError: () => false
  })

/**
 * Whether to retry now: transient, and upstream did not ask for a longer wait
 * than {@link MAX_RETRY_AFTER}.
 */
export const isRetryable = (error: UpstreamError): boolean =>
  isTransient(error) &&
  Option.match(retryAfter(error), {
    onNone: () => true,
    onSome: (wait) => Duration.isLessThanOrEqualTo(wait, MAX_RETRY_AFTER)
  })
