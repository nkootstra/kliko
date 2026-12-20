/**
 * How a call to Kliko Groep can fail: the shared upstream failures from
 * `@kliko/core`'s `Upstream` (no body, URL or address is ever kept), and two of
 * the SDK's own for a calendar it cannot answer from. They stay inside the
 * SDK's raw operations; the `WasteCollector` adapter maps them onto
 * `CollectorUnavailable`. An address Kliko Groep does not know (its exact 412
 * answer), or the national register does not list exactly, is
 * `AddressNotFound` from `@kliko/core`, never one of these. Any status other
 * than a 200, or a 412 with Kliko Groep's exact answer, is an
 * `UpstreamHttpError`.
 */
import { Upstream } from "@kliko/core"
import * as Schema from "effect/Schema"

/**
 * Kliko Groep knows the address and lists days, but none from today on: the
 * years it published have run out and the next is not there yet. Never "no
 * pickups"; answered as unavailable, not transient.
 */
export class NotPublished extends Schema.TaggedError<NotPublished>()("NotPublished", {
  operation: Schema.String
}) {}

/**
 * Kliko Groep knows the address but lists no day at all (27 of 90 sampled
 * homes in Maassluis, 3 of 90 in Oude IJsselstreek, December 2026; most likely
 * flats, which use underground containers). Whether that means no bin at the
 * door or a calendar not filled in is not proven, so it is never "no pickups":
 * the collector answers it as one collection Kliko cannot date
 * (`no_days_published`, the owner's decision of 20 December 2026).
 */
export class NoDays extends Schema.TaggedError<NoDays>()("NoDays", {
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
