/**
 * How a call to Straatbeeld can fail: the shared upstream failures from
 * `@kliko/core`'s `Upstream` (no body, URL or address is ever kept). They stay
 * inside the SDK's raw operations; the `WasteCollector` adapter maps them onto
 * `CollectorUnavailable`. An address Straatbeeld has no calendar for, or the
 * national register does not list, is `AddressNotFound` from `@kliko/core`,
 * never one of these. Any status other than a 200, or a 422 with Straatbeeld's
 * own "no data" message, is an `UpstreamHttpError`.
 */
import { Upstream } from "@kliko/core"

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
