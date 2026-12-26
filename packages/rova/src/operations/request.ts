/**
 * One call to ROVA's API, end to end. Internal to the SDK.
 *
 * The client is the injected `HttpClient`, narrowed with its own combinators:
 * every request goes to the fixed host with the SDK's headers, redirects are
 * never followed, and the client's own tracing is off (its spans would record
 * the URL, whose query is the address). The SDK's span records no address.
 *
 * A response is accepted only as JSON with status 200, an empty 204, or the
 * asking endpoint's own "unknown address" answer (the address endpoint's 404
 * `adres_niet_gevonden`, the GRIP endpoint's 500 `ADDRESS_INVALID`); anything
 * else is an upstream error, the other endpoint's "unknown" answer included.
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

/** An endpoint's own "unknown address" answer: the status and the body that mean only that, and only from it. */
export interface UnknownShape {
  readonly status: number
  readonly is: (body: unknown) => boolean
}

/** `/api/address`: 404 `adres_niet_gevonden`. */
export const ADDRESS_UNKNOWN: UnknownShape = { status: 404, is: Schema.is(UnknownAddressBody) }

/** `/api/my-rova/grip/location`: 500 `ADDRESS_INVALID`. */
export const GRIP_UNKNOWN: UnknownShape = { status: 500, is: Schema.is(GripInvalidAddressBody) }

/** One GET: a path on the fixed host, its query parameters and the endpoint's own "unknown address" answer, if it has one. */
export type Requester = (
  operation: string,
  path: string,
  params: Readonly<Record<string, string>>,
  unknown?: UnknownShape
) => Effect.Effect<Answer, UpstreamError>

/** The JSON body of an accepted response, or the endpoint's "unknown address" answer. */
const answer = (operation: string, unknown: UnknownShape | undefined) =>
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
  if (unknown !== undefined && response.status === unknown.status && Upstream.isJson(response)) {
    // Only this endpoint's own "unknown address" answer means unknown. Any other body under that status is an error,
    // and so is another endpoint's "unknown" body: from here it is an outage, never a home ROVA does not know.
    return Upstream.readJson(operation, response).pipe(
      Effect.flatMap((body): Effect.Effect<Answer, UpstreamError> => unknown.is(body) ? Effect.succeed(Answer.Unknown()) : httpError)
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
  return (operation, path, params, unknown) =>
    Upstream.send(api.get(path, { urlParams: params }), answer(operation, unknown), {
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
