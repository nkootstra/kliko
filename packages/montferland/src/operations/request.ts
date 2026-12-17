/**
 * One call to the Montferland app API's calendar endpoint, end to end.
 * Internal to the SDK.
 *
 * The client is the injected `HttpClient`, narrowed with `Upstream.guard`:
 * every request goes to the fixed host (`API_HOST`) with the SDK's headers
 * and the key as `authToken`, redirects are never followed, and the client's
 * own tracing is off (the URL holds the address). The SDK's span records no
 * address.
 *
 * A response is accepted only as a 200 with the API's JSON whose `errorCode`
 * is `0` (the address and its collections) or the API's own "address not
 * found" code (`2002`). A refused key is a 200 too, with `errorCode` `100`: a
 * lasting failure. Anything else (another status, another code, a page that is
 * not JSON, JSON in another shape) is an upstream error, so a refused key, an
 * outage or a changed API is never read as "not found" or "no pickups".
 * Transient failures are retried by the policy, as a whole: request and body.
 */
import { Upstream } from "@kliko/core"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import type * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import type * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"
import { API_HOST, GARBAGE_PATH, KEY_HEADER, type Options } from "../Config.ts"
import { isRetryable, type MontferlandError, NotConfigured, type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import type { Policy } from "../Retry.ts"
import { type Entry, entriesOf, Found, Missing, type RawAddress, Refused } from "../schemas/Wire.ts"

/** What the API is asked: a postcode, a number and one suffix (letter and addition written together, see `findAddresses`). */
export interface Key {
  readonly postCode: string
  readonly houseNumber: string
  readonly suffix: string
}

/** What an accepted response held: the address and its coming collections, or that the API does not know it. */
export type Answer = Data.TaggedEnum<{
  Known: { readonly address: RawAddress; readonly entries: ReadonlyArray<Entry> }
  Unknown: {}
}>
export const Answer = Data.taggedEnum<Answer>()

/** One lookup of an address. */
export type Requester = (operation: string, key: Key) => Effect.Effect<Answer, MontferlandError>

/** An answer is a few kilobytes (a year of collections); this is far above it. */
export const MAX_BODY_BYTES = 256 * 1024

/** The path for a key, each part encoded; an empty suffix leaves the last segment empty, as the app sends it. */
export const pathOf = (key: Key): string =>
  `${GARBAGE_PATH}/${encodeURIComponent(key.postCode)}/${encodeURIComponent(key.houseNumber)}/${encodeURIComponent(key.suffix)}`

const isJson = (response: HttpClientResponse.HttpClientResponse): boolean =>
  (response.headers["content-type"] ?? "").startsWith("application/json")

const Body = Schema.Union([Found, Missing])

const known = (operation: string, found: Found): Effect.Effect<Answer, UpstreamDecodeError> =>
  entriesOf(found.collections).pipe(
    Effect.mapError((problem) => new UpstreamDecodeError({ operation, issue: problem.issue })),
    Effect.map((entries) => Answer.Known({ address: found.address, entries }))
  )

const isFound = Schema.is(Found)

const isRefused = Schema.is(Refused)

const decoded = (operation: string, body: unknown): Effect.Effect<Answer, UpstreamDecodeError> =>
  Schema.decodeUnknownEffect(Body)(body).pipe(
    Effect.mapError((error) => new UpstreamDecodeError({ operation, issue: Upstream.issueOf(error) })),
    Effect.flatMap((found): Effect.Effect<Answer, UpstreamDecodeError> =>
      isFound(found) ? known(operation, found) : Effect.succeed(Answer.Unknown())
    )
  )

const read = (operation: string, body: unknown): Effect.Effect<Answer, UpstreamDecodeError> =>
  isRefused(body)
    ? Effect.fail(new UpstreamDecodeError({ operation, issue: "the API refused the key (errorCode 100)" }))
    : decoded(operation, body)

/** The answer of a 200 with the API's JSON; anything else fails. */
const answer = (operation: string) => (response: HttpClientResponse.HttpClientResponse): Effect.Effect<Answer, UpstreamError> => {
  if (response.status !== 200) return Effect.flatMap(Upstream.httpError(operation, response), Effect.fail)
  if (!isJson(response)) return Effect.fail(new UpstreamDecodeError({ operation, issue: "the body is not JSON" }))
  return Upstream.readJson(operation, response, MAX_BODY_BYTES).pipe(Effect.flatMap((body) => read(operation, body)))
}

/** Builds the requester, once per layer. Without a key it asks nothing and fails with `NotConfigured`. */
export const makeRequester = (client: HttpClient.HttpClient, options: Options, policy: Policy): Requester =>
  Option.match(options.apiKey, {
    onNone: (): Requester => () => Effect.fail(new NotConfigured()),
    onSome: (key): Requester => {
      // Fixed host, no redirects followed, no client spans.
      const api = Upstream.guard(client, {
        host: API_HOST,
        headers: { "User-Agent": options.userAgent, Accept: "application/json", [KEY_HEADER]: Redacted.value(key) }
      })
      return (operation, address) =>
        Upstream.send(
          api.execute(HttpClientRequest.get(pathOf(address))),
          answer(operation),
          {
            operation,
            timeout: options.requestTimeout,
            policy,
            retryable: isRetryable,
            log: "montferland request failed",
            span: `Montferland.http.${operation}`
          }
        )
    }
  })
