/**
 * How a call to the Montferland app API can fail: the shared upstream
 * failures from `@kliko/core`'s `Upstream` (no body, URL, key or address is
 * ever kept), {@link NotConfigured} when no API key is set, and
 * {@link NotPublished} when an address has no day from today on. They stay
 * inside the SDK's raw operations; the `WasteCollector` adapter maps them onto
 * `CollectorUnavailable`. An address the API does not know (its own
 * "address not found" code) is `AddressNotFound` from `@kliko/core`, never one
 * of these. Any other status or code is an upstream error, never "not found".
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
 * No API key is set (`MONTFERLAND_API_KEY`), so nothing is asked. The
 * collectors are withdrawn in that case, so this is only seen by a caller of
 * the raw SDK.
 */
export class NotConfigured extends Schema.TaggedError<NotConfigured>()("NotConfigured", {}) {
  override get message(): string {
    return "Montferland is switched off: MONTFERLAND_API_KEY is not set"
  }
}

/**
 * The API knows the address but lists no day from today on. It lists only
 * coming collections, so this is never "no pickups": the collector answers it
 * as unavailable, not transient.
 */
export class NotPublished extends Schema.TaggedError<NotPublished>()("NotPublished", {
  operation: Schema.String
}) {}

/** Everything a request can fail with upstream. */
export type MontferlandError = UpstreamError | NotConfigured
