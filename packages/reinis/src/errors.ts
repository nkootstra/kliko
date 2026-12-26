/**
 * How a call to Reinis can fail: the shared upstream failures from
 * `@kliko/core`'s `Upstream` (no body, URL, cookie or address is ever kept).
 * They stay inside the SDK's raw operations; the `WasteCollector` adapter maps
 * them onto `CollectorUnavailable`. An address Reinis does not know, or puts
 * outside its region, is `AddressNotFound` from `@kliko/core`, never one of
 * these. A coming year without a published day, where Reinis does not say
 * the address has no rounds, is `NoData`, mapped by its tag. Anything else
 * the site answers (a changed address form, a block page, a session that did
 * not hold, an answer about another address) is an upstream error, never
 * "not found" or "no pickups".
 */
import { Upstream } from "@kliko/core"
import * as Schema from "effect/Schema"

/**
 * Reinis knows the address but publishes no day for it in the coming year and
 * does not say it has no rounds (in the live checks mostly units with an
 * addition). Its own calendar file answers `503 FEED_UNAVAILABLE` for the same
 * homes, so it is Reinis's "try again later": never "no pickups", and the
 * collector answers it as unavailable, transient.
 */
export class NoData extends Schema.TaggedError<NoData>()("NoData", {
  operation: Schema.String
}) {}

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
