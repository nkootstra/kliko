/**
 * How a call to Straatbeeld can fail: the shared upstream failures from
 * `@kliko/core`'s `Upstream` (no body, URL or address is ever kept). They stay
 * inside the SDK's raw operations; the `WasteCollector` adapter maps them onto
 * `CollectorUnavailable`, as do `NotPublished` and `UnitUnclear`. An address
 * Straatbeeld has no calendar for, or the
 * national register does not list, is `AddressNotFound` from `@kliko/core`,
 * never one of these. Any status other than a 200, or a 422 with Straatbeeld's
 * own "no data" message, is an `UpstreamHttpError`.
 */
import { Upstream } from "@kliko/core"
import * as Schema from "effect/Schema"

/**
 * Straatbeeld answered for a postcode it has a calendar for, but lists no day
 * from today on: the year it published has run out and the next is not
 * activated yet. Straatbeeld never lists past days, so this is never "no
 * pickups"; the collector answers it as unavailable, not transient.
 */
export class NotPublished extends Schema.TaggedError<NotPublished>()("NotPublished", {
  operation: Schema.String
}) {}

/**
 * Straatbeeld gives a unit (asked with its letter, or its addition) other days
 * than its bare house number, or a calendar for one and none for the other.
 * Kliko cannot tell which is the unit's, so it shows neither: the collector
 * answers it as unavailable (`unitUnclear`), not transient, never "not found"
 * and never "no pickups" (see `operations/answers.ts`).
 */
export class UnitUnclear extends Schema.TaggedError<UnitUnclear>()("UnitUnclear", {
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
