/**
 * How a call to BurgerPortaal can fail: the shared upstream failures from
 * `@kliko/core`'s `Upstream` (no body, URL, token or address is ever kept),
 * and {@link NotConfigured} when no API key is set. They stay inside the
 * SDK's raw operations; the `WasteCollector` adapter maps them onto
 * `CollectorUnavailable`. An address BurgerPortaal does not know (`[]`) is
 * `AddressNotFound` from `@kliko/core`, never one of these. A 200 that is not
 * BurgerPortaal's JSON is an `UpstreamDecodeError`, never "not found".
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
 * No API key is set (`BURGERPORTAAL_API_KEY`), so nothing is asked of Google
 * or BurgerPortaal. The collectors are withdrawn in that case, so this is
 * only seen by a caller of the raw SDK.
 */
export class NotConfigured extends Schema.TaggedError<NotConfigured>()("NotConfigured", {}) {
  override get message(): string {
    return "BurgerPortaal is switched off: BURGERPORTAAL_API_KEY is not set"
  }
}

/** Everything an operation can fail with upstream. */
export type BurgerportaalError = UpstreamError | NotConfigured
