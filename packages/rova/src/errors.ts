/**
 * How a call to ROVA can fail: the shared upstream failures from
 * `@kliko/core`'s `Upstream` (no body, URL or address is ever kept), and
 * ROVA's own `UnknownAddress`. They stay inside the SDK's raw operations; the
 * `WasteCollector` adapter maps them onto `CollectorUnavailable`. An address
 * ROVA does not know reaches callers as `AddressNotFound` from `@kliko/core`.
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
 * ROVA does not know the postcode, number and addition: `/api/address`
 * answered 404 with `adres_niet_gevonden`. Internal: a lookup turns it into
 * `AddressNotFound`, and a calendar read for an address found before into an
 * unreadable answer (never "no pickups").
 */
export class UnknownAddress extends Schema.TaggedError<UnknownAddress>()("UnknownAddress", {
  operation: Schema.String
}) {}
