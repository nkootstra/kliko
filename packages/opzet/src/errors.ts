/**
 * How a call to an Opzet deployment can fail: the shared upstream failures
 * from `@kliko/core`'s `Upstream` (no body, URL or address is ever kept). They
 * stay inside the SDK's raw operations; the `WasteCollector` adapter maps them
 * onto `CollectorUnavailable`. Any non-2xx status, including a redirect (a
 * deployment that moved must be verified again), is an `UpstreamHttpError`.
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
