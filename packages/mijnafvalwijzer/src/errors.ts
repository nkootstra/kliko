/**
 * How a call to MijnAfvalwijzer can fail: the shared upstream failures from
 * `@kliko/core`'s `Upstream` (no body, URL or address is ever kept), plus
 * `PageNotFound`. They stay inside the SDK's raw operations; the
 * `WasteCollector` adapter maps them onto `CollectorUnavailable` from
 * `@kliko/core`. Address errors come from `@kliko/core` directly: an address
 * the site does not know is `AddressNotFound`, never one of these. A redirect
 * other than the site's own "unknown address" page is an `UpstreamHttpError`;
 * a page that is not the calendar page the SDK knows is an
 * `UpstreamDecodeError`.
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
 * The site does not know the requested postcode and number: it redirected to
 * its own "unknown address" page. Internal: a lookup turns it into
 * `AddressNotFound`, and a calendar read for an address found before into an
 * unreadable answer (never "no pickups").
 */
export class PageNotFound extends Schema.TaggedError<PageNotFound>()("PageNotFound", {
  operation: Schema.String
}) {}
