/**
 * How a call to Omrin can fail: the shared upstream failures from
 * `@kliko/core`'s `Upstream` (no body, URL or address is ever kept). They stay
 * inside the SDK's raw operations; the `WasteCollector` adapter maps them onto
 * `CollectorUnavailable`. An address Omrin's address lookup does not know (a
 * `204`) is `AddressNotFound` from `@kliko/core`, never one of these. A form
 * that is not accepted, a session that holds another address, or a result
 * page without a calendar is an `UpstreamDecodeError`, never "not found" or
 * "no pickups".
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
