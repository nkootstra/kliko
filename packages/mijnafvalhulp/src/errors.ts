/**
 * How a call to Afvalhulp can fail: the shared upstream failures from
 * `@kliko/core`'s `Upstream` (no body, URL or address is ever kept), and
 * {@link PostcodeNotServed}, Afvalhulp's own answer for a postcode outside
 * its participating municipalities. The upstream failures stay inside the
 * SDK's raw operations; the `WasteCollector` adapter maps them onto
 * `CollectorUnavailable` from `@kliko/core`. An address Afvalhulp does not
 * know is `AddressNotFound` from `@kliko/core`, never one of these. A
 * redirect where none belongs is an `UpstreamHttpError`; a session that did
 * not hold, or a page about another address, is an `UpstreamDecodeError`.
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
 * Afvalhulp said it is not available for this postcode ("Afvalhulp is nog
 * niet beschikbaar voor deze postcode"). It carries no address. The
 * collector answers it as not found: Afvalhulp is not this address's calendar.
 */
export class PostcodeNotServed extends Schema.TaggedError<PostcodeNotServed>()("PostcodeNotServed", {}) {
  override get message(): string {
    return "Afvalhulp is not available for this postcode"
  }
}
