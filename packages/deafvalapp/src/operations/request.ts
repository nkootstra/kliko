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
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import type * as HttpClientResponse from "effect/http/HttpClientResponse"
import { HOST, type Options, SERVLET_PATH } from "../Config.ts"
import { isRetryable, TransportError, type UpstreamError, UpstreamDecodeError, UpstreamHttpError } from "../errors.ts"
import type { Policy } from "../Retry.ts"
import { type Entry, parse } from "../schemas/Wire.ts"

/** One GET of the servlet with these query parameters: the collections it lists. */
export type Requester = (operation: string, params: Readonly<Record<string, string>>) => Effect.Effect<ReadonlyArray<Entry>, UpstreamError>

const retryAfterSeconds = (value: string | undefined): number | null =>
  value !== undefined && /^\d+$/.test(value.trim()) ? Number(value) : null

/** The collections of a 200; anything else fails. */
const answer = (operation: string) =>
(response: HttpClientResponse.HttpClientResponse): Effect.Effect<ReadonlyArray<Entry>, UpstreamError> =>
  response.status === 200
    ? response.text.pipe(
      Effect.mapError(() => new UpstreamDecodeError({ operation, issue: "the body could not be read" })),
      Effect.flatMap((body) => parse(body).pipe(Effect.mapError((issue) => new UpstreamDecodeError({ operation, issue }))))
    )
    : Effect.fail(
      new UpstreamHttpError({ operation, status: response.status, retryAfterSeconds: retryAfterSeconds(response.headers["retry-after"]) })
    )

/** Builds the requester once per layer. */
export const makeRequester = (client: HttpClient.HttpClient, options: Options, policy: Policy): Requester => {
  const api = client.pipe(
    HttpClient.mapRequest(Function.flow(
      HttpClientRequest.prependUrl(HOST),
      HttpClientRequest.setHeaders({ "User-Agent": options.userAgent })
    )),
    // Never follow a redirect: the host is fixed. And no client spans: they would record the URL.
    HttpClient.transformResponse(Function.flow(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
      Effect.provideService(HttpClient.TracerDisabledWhen, () => true)
    ))
  )
  return (operation, params) => {
    const timedOut = () =>
      new TransportError({ operation, reason: "timeout", detail: `no response within ${options.requestTimeout.toString()}` })
    return api.get(SERVLET_PATH, { urlParams: params }).pipe(
      Effect.catchTag("HttpClientError", (error) =>
        Effect.fail(new TransportError({ operation, reason: "network", detail: error.reason._tag }))),
      Effect.flatMap(answer(operation)),
      Effect.timeoutOrElse({ duration: options.requestTimeout, orElse: () => Effect.fail(timedOut()) }),
      Effect.tapError((error) =>
        Effect.logDebug("deafvalapp request failed").pipe(Effect.annotateLogs({ operation, error: error._tag }))),
      Effect.retry({ schedule: policy, while: isRetryable }),
      Effect.withSpan(`DeAfvalApp.http.${operation}`)
    )
  }
}
