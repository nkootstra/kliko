/**
 * How a call to Montferland's afvalwijzer can fail: the shared upstream
 * failures from `@kliko/core`'s `Upstream` (no body, URL, cookie or address is
 * ever kept), and {@link NotPublished} when a known address has no day in any
 * published year. They stay inside the SDK's raw operations; the
 * `WasteCollector` adapter maps them onto `CollectorUnavailable`. An address
 * the site refuses in its own words is `AddressNotFound` from `@kliko/core`,
 * never one of these. Anything else is an upstream error, never "not found"
 * or "no pickups".
 */
import { Upstream } from "@kliko/core"
import * as Schema from "effect/Schema"

export const {
  isRetryable,
  isTransient,
  MAX_RETRY_AFTER,
  retryAfter,
  TransportError,
  UpstreamDecodeError,
  UpstreamHttpError
} = Upstream
export type TransportError = Upstream.TransportError
export type UpstreamDecodeError = Upstream.UpstreamDecodeError
export type UpstreamHttpError = Upstream.UpstreamHttpError
export type UpstreamError = Upstream.UpstreamError

/**
 * The site knows the address, but its printable calendar lists no day in any
 * year asked for (it knows Zevenaar's addresses this way). Never "no
 * pickups": the collector answers it as unavailable, not transient.
 */
export class NotPublished extends Schema.TaggedError<NotPublished>()("NotPublished", {
  operation: Schema.String
}) {}

/** Everything a request can fail with upstream. */
export type MontferlandError = UpstreamError
