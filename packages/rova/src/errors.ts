/**
 * How a call to ROVA can fail. These stay inside the SDK's raw
 * operations; the `WasteCollector` adapter maps them onto `CollectorUnavailable`
 * from `@kliko/core`. Address errors come from `@kliko/core` directly: an
 * address ROVA does not know is `AddressNotFound`, never one of these.
 */
import * as Duration from "effect/Duration"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

/**
 * An HTTP status the SDK does not expect, including any redirect (the SDK
 * never follows one). No body is kept: it can echo the request (an address).
 * `retryAfterSeconds` is the `Retry-After` header, when it was a number.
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
 * The response was not what the SDK knows: not JSON, a field missing, a date
 * it could not read, or an answer about another address. `issue` says where
 * without quoting values; there is no payload, because a response names the
 * address.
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
    return `${this.operation} could not reach ROVA (${this.reason}): ${this.detail}`
  }
}

/** Failures of any upstream call. */
export type UpstreamError = UpstreamHttpError | UpstreamDecodeError | TransportError

/** The longest `Retry-After` the SDK waits for: a Worker request should not hang. */
export const MAX_RETRY_AFTER: Duration.Duration = Duration.seconds(3)

/** How long upstream asked to wait, if it did. */
export const retryAfter = (error: UpstreamError): Option.Option<Duration.Duration> =>
  Match.valueTags(error, {
    UpstreamHttpError: ({ retryAfterSeconds }) =>
      retryAfterSeconds === null ? Option.none() : Option.some(Duration.seconds(retryAfterSeconds)),
    UpstreamDecodeError: () => Option.none(),
    TransportError: () => Option.none()
  })

/** Failures where asking again may succeed: network errors, timeouts, 5xx, 408 and 429. */
export const isTransient = (error: UpstreamError): boolean =>
  Match.valueTags(error, {
    TransportError: () => true,
    UpstreamHttpError: ({ status }) => status >= 500 || status === 408 || status === 429,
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

/**
 * ROVA does not know the postcode, number and addition: `/api/address`
 * answered 404 with `adres_niet_gevonden`. Internal: a lookup turns it into
 * `AddressNotFound`, and a calendar read for an address found before into an
 * unreadable answer (never "no pickups").
 */
export class UnknownAddress extends Schema.TaggedError<UnknownAddress>()("UnknownAddress", {
  operation: Schema.String
}) {}
