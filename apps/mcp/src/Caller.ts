/**
 * Who is calling: the owner (bearer token matches `KLIKO_AUTH_TOKEN`) or a
 * guest (no Authorization header). A wrong token is refused outright with
 * 401, so a typo never silently downgrades the owner to a guest.
 *
 * OAuth seam: a future OAuth resource server replaces `authenticate` (verify
 * an access token, map its subject to a `Caller`) and nothing else changes.
 */
import * as Context from "effect/Context"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"
import { Mac } from "effect/crypto"

export type Caller = Data.TaggedEnum<{
  /** Holds the owner token: may use the default address and owner-only tools. */
  Owner: {}
  /** Anonymous: must name an address; read-only tools; rate limited. */
  Guest: { readonly clientKey: string }
}>
export const Caller = Data.taggedEnum<Caller>()

export class CurrentCaller extends Context.Service<CurrentCaller, Caller>()("@kliko/mcp/CurrentCaller") {}

/**
 * Whether the guest limit let this tool call through. The MCP middleware asks the limiter once, before the handler
 * runs; a `limited` call answers with a rate-limit tool error and asks nothing of the calendar. The owner, and
 * requests other than `tools/call`, are always `admitted`.
 */
export class Admission extends Context.Service<Admission, "admitted" | "limited">()("@kliko/mcp/Admission") {}

/** The request carried a credential that is not the owner token. */
export class InvalidToken extends Schema.TaggedError<InvalidToken>()("InvalidToken", {}) {}

const encoder = new TextEncoder()

/**
 * Compares in constant time. Both sides are padded to the same length first,
 * and the length check is folded in at the end, so timing reveals neither
 * the token nor its length.
 */
export const tokensMatch = (given: string, expected: Redacted.Redacted<string>): boolean => {
  const a = encoder.encode(given)
  const b = encoder.encode(Redacted.value(expected))
  const size = Math.max(a.length, b.length, 1)
  const pad = (bytes: Uint8Array) => {
    const out = new Uint8Array(size)
    out.set(bytes)
    return out
  }
  return Mac.timingSafeEqual(pad(a), pad(b)) && a.length === b.length
}

const BEARER = /^Bearer\s+(\S+)\s*$/i

/** Guests are keyed by client IP (Cloudflare sets `cf-connecting-ip`) for rate limiting. */
const clientKeyOf = (headers: Readonly<Record<string, string | undefined>>): string =>
  headers["cf-connecting-ip"] ?? headers["x-forwarded-for"]?.split(",")[0]?.trim() ?? "unknown"

export const authenticate = (
  headers: Readonly<Record<string, string | undefined>>,
  ownerToken: Option.Option<Redacted.Redacted<string>>
): Effect.Effect<Caller, InvalidToken> => {
  const authorization = headers["authorization"]
  if (authorization === undefined || authorization.trim() === "") {
    return Effect.succeed(Caller.Guest({ clientKey: clientKeyOf(headers) }))
  }
  const token = BEARER.exec(authorization)?.[1]
  return Option.match(ownerToken, {
    // No owner configured: any credential is wrong, so say so instead of ignoring it.
    onNone: () => Effect.fail(new InvalidToken()),
    onSome: (expected) =>
      token !== undefined && tokensMatch(token, expected) ? Effect.succeed(Caller.Owner()) : Effect.fail(new InvalidToken())
  })
}
