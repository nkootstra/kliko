/**
 * How a call to Circulus can fail: the shared upstream failures from
 * `@kliko/core`'s `Upstream` (no body, URL or address is ever kept). They stay
 * inside the SDK's raw operations; the `WasteCollector` adapter maps them onto
 * `CollectorUnavailable` from `@kliko/core`. Address errors come from
 * `@kliko/core` directly: an address Circulus does not know is
 * `AddressNotFound`, never one of these. A redirect where none belongs is an
 * `UpstreamHttpError`; a session that did not hold, or an answer about another
 * address, is an `UpstreamDecodeError`.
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
