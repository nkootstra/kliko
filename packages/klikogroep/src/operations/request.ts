/**
 * One call to a Kliko Groep portal's calendar route, end to end. Internal to
 * the SDK.
 *
 * The client is the injected `HttpClient`, narrowed with `Upstream.guard`:
 * every request goes to the portal's fixed host with the SDK's headers,
 * redirects are never followed, and the client's own tracing is off (its
 * spans would record the URL, whose path is the address). No cookie, token or
 * browser header is sent: the route answers without one. The SDK's span
 * and errors record no URL.
 *
 * A response is accepted only as a 200 with the calendar's JSON, or a 412
 * whose JSON is exactly Kliko Groep's "unknown address" answer. Anything else
 * (another status, another 412, a page that is not JSON, JSON in another
 * shape) is an upstream error, so a block page, an outage or a changed route
 * is never read as "not found" or "no pickups". Transient failures are
 * retried by the policy, as a whole: request and body.
 */
import { Upstream } from "@kliko/core"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import type * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { CALENDAR_PATH, type Options } from "../Config.ts"
import { isRetryable, type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import type { Portal } from "../Registry.ts"
import type { Policy } from "../Retry.ts"
import { CalendarResponse, type Entry, entriesOf, NotFound } from "../schemas/Wire.ts"

/** What Kliko Groep is asked: a postcode and house number. It takes no letter or addition (see `findAddresses`). */
export interface Key {
  readonly postCode: string
  readonly houseNumber: string
}

/** What an accepted response held: the address's collections, or that the portal does not know it. */
export type Answer = Data.TaggedEnum<{
  Known: { readonly entries: ReadonlyArray<Entry> }
  Unknown: {}
}>
export const Answer = Data.taggedEnum<Answer>()

/** One lookup of an address. */
export type Requester = (operation: string, key: Key) => Effect.Effect<Answer, UpstreamError>

/** Two years of days are about 6 KiB; this leaves room for many more streams without straining a Worker. */
export const MAX_BODY_BYTES = 256 * 1024

/** The path for an address on a portal. The postcode and number are the SDK's own, already checked (`\d{4}[A-Z]{2}`, digits). */
export const pathOf = (portal: Portal, key: Key): string => `${CALENDAR_PATH}/${portal.clientId}/${key.postCode}/${key.houseNumber}`

const known = (operation: string, body: unknown): Effect.Effect<Answer, UpstreamDecodeError> =>
  Upstream.decodeWith(operation, CalendarResponse)(body).pipe(
    Effect.flatMap((decoded) =>
      entriesOf(decoded.calendar).pipe(Effect.mapError((problem) => new UpstreamDecodeError({ operation, issue: problem.issue })))
    ),
    Effect.map((entries) => Answer.Known({ entries }))
  )

const isNotFound = Schema.decodeUnknownOption(NotFound, { onExcessProperty: "error" })

/** A 412 is "not found" only with Kliko Groep's exact answer; any other 412 is an HTTP error, never "not found". */
const refused = (operation: string, response: HttpClientResponse.HttpClientResponse, body: unknown): Effect.Effect<Answer, UpstreamError> =>
  // Exactly Kliko Groep's body: `Schema.is` would ignore an extra field, so decode with excess properties refused.
  Option.isSome(isNotFound(body)) ? Effect.succeed(Answer.Unknown()) : Upstream.failHttp(operation, response)

/** The answer of a 200 or a 412 with Kliko Groep's JSON; anything else fails. */
const answer = (operation: string) => (response: HttpClientResponse.HttpClientResponse): Effect.Effect<Answer, UpstreamError> => {
  if (response.status !== 200 && response.status !== 412) return Upstream.failHttp(operation, response)
  if (!Upstream.isJson(response)) {
    return response.status === 200 ? Effect.fail(Upstream.notJson(operation)) : Upstream.failHttp(operation, response)
  }
  return Upstream.readJson(operation, response, MAX_BODY_BYTES).pipe(
    Effect.flatMap((body) => response.status === 200 ? known(operation, body) : refused(operation, response, body))
  )
}

/** Builds the requester for one portal, once per layer. */
export const makeRequester = (client: HttpClient.HttpClient, portal: Portal, options: Options, policy: Policy): Requester => {
  // Fixed host, no redirects followed, no client spans (they would record the URL, which holds the address).
  const api = Upstream.guard(client, {
    host: portal.host,
    headers: { "User-Agent": options.userAgent, Accept: "application/json" }
  })
  return (operation, key) =>
    Upstream.send(api.get(pathOf(portal, key)), answer(operation), {
      operation,
      timeout: options.requestTimeout,
      policy,
      retryable: isRetryable,
      log: "klikogroep request failed",
      span: `KlikoGroep.http.${operation}`
    })
}
