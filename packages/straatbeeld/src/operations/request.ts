/**
 * One call to a Straatbeeld deployment's calendar endpoint, end to end.
 * Internal to the SDK.
 *
 * The client is the injected `HttpClient`, narrowed with `Upstream.guard`:
 * every request goes to the deployment's fixed host with the SDK's headers,
 * redirects are never followed, and the client's own tracing is off. The
 * address travels in the body, never the URL; the SDK's span records no
 * address. No `Origin` or browser header is sent: the deployment's own API
 * host answers without one. `house_letter` is empty for a bare number, or
 * holds one value for a unit (see `answers.ts` for which).
 *
 * A response is accepted only as a 200 with the calendar's JSON, or a 422
 * whose JSON is exactly Straatbeeld's "no data" message. Anything else
 * (another status, another 422, a page that is not JSON, JSON in another
 * shape) is an upstream error, so a block page, an outage or a changed API is
 * never read as "not found" or "no pickups". Transient failures are retried by
 * the policy, as a whole: request and body.
 */
import { Upstream } from "@kliko/core"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import type * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import type * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Schema from "effect/Schema"
import { CALENDAR_PATH, type Options } from "../Config.ts"
import { isRetryable, type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import type { Policy } from "../Retry.ts"
import { CalendarResponse, type Entry, entriesOf, NoData } from "../schemas/Wire.ts"

/** What Straatbeeld is asked: a postcode, a number, and what goes in `house_letter` (`null` for the bare number). */
export interface Key {
  readonly postCode: string
  readonly houseNumber: string
  readonly houseLetter: string | null
}

/** What an accepted response held: the collections Straatbeeld lists for what was asked, or that it has none. */
export type Answer = Data.TaggedEnum<{
  Known: { readonly entries: ReadonlyArray<Entry> }
  Unknown: {}
}>
export const Answer = Data.taggedEnum<Answer>()

/** One lookup of an address. */
export type Requester = (operation: string, key: Key) => Effect.Effect<Answer, UpstreamError>

/** The body Straatbeeld's own calendar page posts: `house_letter` empty, or one letter in upper case. */
export const RequestBody = Schema.Struct({
  postal_code: Schema.String,
  house_number: Schema.String,
  house_letter: Schema.NullOr(Schema.String)
})

/** A calendar is ten-odd kilobytes for the rest of a year; a whole year stays far below this. */
export const MAX_BODY_BYTES = 512 * 1024

const isJson = (response: HttpClientResponse.HttpClientResponse): boolean =>
  (response.headers["content-type"] ?? "").startsWith("application/json")

const decode = <A>(operation: string, schema: Schema.Decoder<A>, body: unknown): Effect.Effect<A, UpstreamDecodeError> =>
  Schema.decodeUnknownEffect(schema)(body).pipe(
    Effect.mapError((error) => new UpstreamDecodeError({ operation, issue: Upstream.issueOf(error) }))
  )

const known = (operation: string, body: unknown): Effect.Effect<Answer, UpstreamDecodeError> =>
  decode(operation, CalendarResponse, body).pipe(
    Effect.flatMap((decoded) =>
      entriesOf(decoded.collections).pipe(Effect.mapError((problem) => new UpstreamDecodeError({ operation, issue: problem.issue })))
    ),
    Effect.map((entries) => Answer.Known({ entries }))
  )

/** A 422 is "no calendar" only with Straatbeeld's exact message; any other 422 is an HTTP error, never "not found". */
const refused = (operation: string, response: HttpClientResponse.HttpClientResponse, body: unknown): Effect.Effect<Answer, UpstreamError> =>
  Schema.is(NoData)(body) ? Effect.succeed(Answer.Unknown()) : Effect.flatMap(Upstream.httpError(operation, response), Effect.fail)

/** The answer of a 200 or a 422 with Straatbeeld's JSON; anything else fails. */
const answer = (operation: string) => (response: HttpClientResponse.HttpClientResponse): Effect.Effect<Answer, UpstreamError> => {
  if (response.status !== 200 && response.status !== 422) return Effect.flatMap(Upstream.httpError(operation, response), Effect.fail)
  if (!isJson(response)) {
    return response.status === 200
      ? Effect.fail(new UpstreamDecodeError({ operation, issue: "the body is not JSON" }))
      : Effect.flatMap(Upstream.httpError(operation, response), Effect.fail)
  }
  return Upstream.readJson(operation, response, MAX_BODY_BYTES).pipe(
    Effect.flatMap((body) => response.status === 200 ? known(operation, body) : refused(operation, response, body))
  )
}

/** Builds the requester for one deployment's API host (`https://drimmelen.api.straatbeeld.online`), once per layer. */
export const makeRequester = (client: HttpClient.HttpClient, host: string, options: Options, policy: Policy): Requester => {
  // Fixed host, no redirects followed, no client spans.
  const api = Upstream.guard(client, {
    host,
    headers: { "User-Agent": options.userAgent, Accept: "application/json" }
  })
  return (operation, key) =>
    Upstream.send(
      HttpClientRequest.post(CALENDAR_PATH).pipe(
        HttpClientRequest.schemaBodyJson(RequestBody)({ postal_code: key.postCode, house_number: key.houseNumber, house_letter: key.houseLetter }),
        // Encoding a body the SDK built itself from strings cannot fail; if it ever does, that is a bug.
        Effect.orDie,
        Effect.flatMap((built) => api.execute(built))
      ),
      answer(operation),
      { operation, timeout: options.requestTimeout, policy, retryable: isRetryable, log: "straatbeeld request failed", span: `Straatbeeld.http.${operation}` }
    )
}
