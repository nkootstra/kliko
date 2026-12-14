/**
 * How a call to Irado can fail: the shared upstream failures from
 * `@kliko/core`'s `Upstream` (no body, URL or address is ever kept). They stay
 * inside the SDK's raw operations; the `WasteCollector` adapter maps them onto
 * `CollectorUnavailable`. An address Irado does not know (`{"valid":false}`)
 * is `AddressNotFound` from `@kliko/core`, never one of these. A 200 that is
 * not Irado's JSON (a block page, a maintenance page) is an
 * `UpstreamDecodeError`, never "not found".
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
