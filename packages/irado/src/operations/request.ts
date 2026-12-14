/**
 * One call to Irado's pickups endpoint, end to end. Internal to the SDK.
 *
 * The client is the injected `HttpClient`, narrowed with `Upstream.guard`:
 * every request goes to the fixed host with the SDK's headers, redirects are
 * never followed, and the client's own tracing is off (its spans would record
 * the URL, whose query is the address). No cookie is sent or kept: Irado sets
 * a session cookie, which the calendar does not need.
 *
 * A response is accepted only as a 200 with JSON in one of Irado's two shapes
 * (`{"valid":false}`, or a calendar). Anything else (another status, a page
 * that is not JSON, JSON in another shape) is an upstream error, so a block
 * page, an outage or a changed API is never read as "not found" or "no
 * pickups". Transient failures are retried by the policy, as a whole: request
 * and body.
 */
import { Upstream } from "@kliko/core"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import type * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Schema from "effect/Schema"
import { BASE_PATH, HOST, type Options } from "../Config.ts"
import { isRetryable, TransportError, type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import type { Policy } from "../Retry.ts"
import { type Entry, entriesOf, PickupsResponse } from "../schemas/Wire.ts"

/** The address as Irado's query takes it: postcode, number and one extension (`A`, `2`, `A-2`). */
export interface Key {
  readonly postCode: string
  readonly houseNumber: string
  readonly extension: string
}

/** What an accepted response held: the address's pickups, or that Irado does not know it. */
export type Answer = Data.TaggedEnum<{
  Known: { readonly entries: ReadonlyArray<Entry> }
  Unknown: {}
}>
export const Answer = Data.taggedEnum<Answer>()

/** One lookup of an address. */
export type Requester = (operation: string, key: Key) => Effect.Effect<Answer, UpstreamError>

/** The query, with Irado's own parameter names (`extention` is Irado's spelling). */
export const paramsOf = (key: Key): Record<string, string> => ({
  zipcode: key.postCode,
  number: key.houseNumber,
  extention: key.extension
})

const isJson = (response: HttpClientResponse.HttpClientResponse): boolean =>
  (response.headers["content-type"] ?? "").startsWith("application/json")

/** The answer of a 200 with Irado's JSON; anything else fails. */
const answer = (operation: string) => (response: HttpClientResponse.HttpClientResponse): Effect.Effect<Answer, UpstreamError> => {
  if (response.status !== 200) return Effect.flatMap(Upstream.httpError(operation, response), Effect.fail)
  if (!isJson(response)) return Effect.fail(new UpstreamDecodeError({ operation, issue: "the body is not JSON" }))
  return Upstream.readJson(operation, response).pipe(
    Effect.flatMap((body) =>
      Schema.decodeUnknownEffect(PickupsResponse)(body).pipe(
        Effect.mapError((error) => new UpstreamDecodeError({ operation, issue: Upstream.issueOf(error) }))
      )
    ),
    Effect.flatMap((decoded): Effect.Effect<Answer, UpstreamDecodeError> =>
      decoded.valid
        ? entriesOf(decoded.calendar_data.pickups).pipe(
          Effect.map((entries) => Answer.Known({ entries })),
          Effect.mapError((problem) => new UpstreamDecodeError({ operation, issue: problem.issue }))
        )
        : Effect.succeed(Answer.Unknown())
    )
  )
}

/** Builds the requester once per layer. */
export const makeRequester = (client: HttpClient.HttpClient, options: Options, policy: Policy): Requester => {
  // Fixed host, no redirects followed, no client spans (they would record the URL, which is the address).
  const api = Upstream.guard(client, {
    host: `${HOST}${BASE_PATH}`,
    headers: { "User-Agent": options.userAgent, Accept: "application/json" }
  })
  return (operation, key) => {
    const timedOut = () =>
      new TransportError({ operation, reason: "timeout", detail: `no response within ${options.requestTimeout.toString()}` })
    return api.get("/location/address/calendar/pickups", { urlParams: paramsOf(key) }).pipe(
      Effect.catchTag("HttpClientError", (error) =>
        Effect.fail(new TransportError({ operation, reason: "network", detail: error.reason._tag }))),
      Effect.flatMap(answer(operation)),
      Effect.timeoutOrElse({ duration: options.requestTimeout, orElse: () => Effect.fail(timedOut()) }),
      Effect.tapError((error) => Effect.logDebug("irado request failed").pipe(Effect.annotateLogs({ operation, error: error._tag }))),
      Effect.retry({ schedule: policy, while: isRetryable }),
      Effect.withSpan(`Irado.http.${operation}`)
    )
  }
}
