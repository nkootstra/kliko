/**
 * One call to DeAfvalApp's data service, end to end. Internal to the SDK.
 *
 * The client is the injected `HttpClient`, narrowed with its own combinators:
 * every request goes to the fixed host and servlet with the SDK's user agent,
 * redirects are never followed, and the client's own tracing is off (its spans
 * would record the URL, whose query is the address). The SDK's span records no
 * address.
 *
 * Only a 200 is an answer; its body is parsed by `schemas/Wire.ts`, which
 * fails closed. Every other status is an upstream error, so an outage is never
 * read as "no pickups". The service sends no content type, so none is
 * checked. Transient failures are retried by the policy, as a whole: request
 * and body.
 */
import { Upstream } from "@kliko/core"
import * as Effect from "effect/Effect"
import type * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientResponse from "effect/http/HttpClientResponse"
import { HOST, type Options, SERVLET_PATH } from "../Config.ts"
import { isRetryable, type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import type { Policy } from "../Retry.ts"
import { type Entry, MAX_BODY_LENGTH, parse } from "../schemas/Wire.ts"

/** One GET of the servlet with these query parameters: the collections it lists. */
export type Requester = (operation: string, params: Readonly<Record<string, string>>) => Effect.Effect<ReadonlyArray<Entry>, UpstreamError>

/** The collections of a 200; anything else fails. */
const answer = (operation: string) =>
(response: HttpClientResponse.HttpClientResponse): Effect.Effect<ReadonlyArray<Entry>, UpstreamError> =>
  response.status === 200
    // Read no further than Wire's own limit (in bytes here; Wire checks characters too).
    ? Upstream.readText(operation, response, MAX_BODY_LENGTH).pipe(
      Effect.flatMap((body) => parse(body).pipe(Effect.mapError((problem) => new UpstreamDecodeError({ operation, issue: problem.issue }))))
    )
    : Effect.flatMap(Upstream.httpError(operation, response), Effect.fail)

/** Builds the requester once per layer. */
export const makeRequester = (client: HttpClient.HttpClient, options: Options, policy: Policy): Requester => {
  // Fixed host, no redirects followed, no client spans (they would record the URL, which is the address).
  const api = Upstream.guard(client, { host: HOST, headers: { "User-Agent": options.userAgent } })
  return (operation, params) =>
    Upstream.send(api.get(SERVLET_PATH, { urlParams: params }), answer(operation), {
      operation,
      timeout: options.requestTimeout,
      policy,
      retryable: isRetryable,
      log: "deafvalapp request failed",
      span: `DeAfvalApp.http.${operation}`
    })
}
