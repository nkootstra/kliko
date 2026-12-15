/**
 * How a call to Reinis can fail: the shared upstream failures from
 * `@kliko/core`'s `Upstream` (no body, URL, cookie or address is ever kept).
 * They stay inside the SDK's raw operations; the `WasteCollector` adapter maps
 * them onto `CollectorUnavailable`. An address Reinis does not know, or puts
 * outside its region, is `AddressNotFound` from `@kliko/core`, never one of
 * these. Anything else the site answers (a changed address form, a block
 * page, a session that did not hold, an answer about another address) is an
 * upstream error, never "not found" or "no pickups".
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
