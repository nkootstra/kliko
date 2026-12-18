/**
 * One call to ROVA's API, end to end. Internal to the SDK.
 *
 * The client is the injected `HttpClient`, narrowed with its own combinators:
 * every request goes to the fixed host with the SDK's headers, redirects are
 * never followed, and the client's own tracing is off (its spans would record
 * the URL, whose query is the address). The SDK's span records no address.
 *
 * A response is accepted only as JSON with status 200, an empty 204, or an
 * endpoint's own "unknown address" answer (the address endpoint's 404, the
 * GRIP endpoint's 500 `ADDRESS_INVALID`); anything else is an upstream error.
 * Transient failures are retried by the policy, as a whole: request and body.
 */
import { Upstream } from "@kliko/core"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import type * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Schema from "effect/Schema"
import { HOST, type Options } from "../Config.ts"
import { isRetryable, UnknownAddress, type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import type { Policy } from "../Retry.ts"
import { GripInvalidAddressBody, UnknownAddressBody } from "../schemas/Wire.ts"

/** What an accepted response held: JSON, nothing (204), or an endpoint's "unknown address". */
export type Answer = Data.TaggedEnum<{
  Json: { readonly body: unknown }
  NoContent: {}
  Unknown: {}
}>
export const Answer = Data.taggedEnum<Answer>()

/** One GET: a path on the fixed host and its query parameters. */
export type Requester = (
  operation: string,
  path: string,
  params: Readonly<Record<string, string>>
) => Effect.Effect<Answer, UpstreamError>

/** The JSON body of an accepted response, or the "unknown address" answer. */
const answer = (operation: string) =>
(
  response: HttpClientResponse.HttpClientResponse
): Effect.Effect<Answer, UpstreamError> => {
  // Fails with the HTTP error, its Retry-After read against Clock.
  const httpError = Upstream.failHttp(operation, response)
  if (response.status === 200) {
    return Upstream.isJson(response)
      ? Effect.map(Upstream.readJson(operation, response), (body) => Answer.Json({ body }))
      : Effect.fail(Upstream.notJson(operation))
  }
  if (response.status === 204) return Effect.succeed(Answer.NoContent())
  if ((response.status === 404 || response.status === 500) && Upstream.isJson(response)) {
    // Only ROVA's own "unknown address" answers mean unknown; any other 404 or 500 is an error.
    const unknown = response.status === 404 ? Schema.is(UnknownAddressBody) : Schema.is(GripInvalidAddressBody)
    return Upstream.readJson(operation, response).pipe(
      Effect.flatMap((body): Effect.Effect<Answer, UpstreamError> => unknown(body) ? Effect.succeed(Answer.Unknown()) : httpError)
    )
  }
  return httpError
}

/** Builds the requester once per layer. */
export const makeRequester = (client: HttpClient.HttpClient, options: Options, policy: Policy): Requester => {
  // Fixed host, no redirects followed, no client spans (they would record the URL, whose query is the address).
  const api = Upstream.guard(client, {
    host: HOST,
    headers: { "User-Agent": options.userAgent, Accept: "application/json" }
  })
  return (operation, path, params) =>
    Upstream.send(api.get(path, { urlParams: params }), answer(operation), {
      operation,
      timeout: options.requestTimeout,
      policy,
      retryable: isRetryable,
      log: "rova request failed",
      span: `Rova.http.${operation}`
    })
}

/** The JSON of an answer that must hold JSON: "unknown address" is its own error, an empty answer unreadable. */
export const jsonOf = (operation: string) => (answered: Answer): Effect.Effect<unknown, UpstreamDecodeError | UnknownAddress> =>
  Answer.$match(answered, {
    Json: ({ body }) => Effect.succeed(body),
    NoContent: () => Effect.fail(new UpstreamDecodeError({ operation, issue: "an empty answer" })),
    Unknown: () => Effect.fail(new UnknownAddress({ operation }))
  })
