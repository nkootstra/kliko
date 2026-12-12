/**
 * How a call to MijnAfvalwijzer can fail. These stay inside the SDK's raw
 * operations; the `WasteCollector` adapter maps them onto `CollectorUnavailable`
 * from `@kliko/core`. Address errors come from `@kliko/core` directly: an
 * address the site does not know is `AddressNotFound`, never one of these.
 */
import * as Duration from "effect/Duration"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

/**
 * A non-2xx HTTP status, or a redirect other than the site's own "unknown
 * address" page (the SDK never follows one). `body` is truncated; it can echo
 * the request (an address), so never log it whole.
 * `retryAfterSeconds` is the `Retry-After` header, when it was a number.
 */
export class UpstreamHttpError extends Schema.TaggedError<UpstreamHttpError>()("UpstreamHttpError", {
  operation: Schema.String,
  status: Schema.Number,
  body: Schema.String,
  retryAfterSeconds: Schema.NullOr(Schema.Number)
}) {
  override get message(): string {
    return `${this.operation} failed with HTTP ${this.status}`
  }
}

/**
 * The page was not the calendar page the SDK knows: no address heading, a
 * date it could not read, a calendar cut off. `issue` says what, without page
 * content; there is no payload, because the page shows the address.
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
    return `${this.operation} could not reach MijnAfvalwijzer (${this.reason}): ${this.detail}`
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
 * The site does not know the requested postcode and number: it redirected to
 * its own "unknown address" page. Internal: a lookup turns it into
 * `AddressNotFound`, and a calendar read for an address found before into an
 * unreadable answer (never "no pickups").
 */
export class PageNotFound extends Schema.TaggedError<PageNotFound>()("PageNotFound", {
  operation: Schema.String
}) {}
