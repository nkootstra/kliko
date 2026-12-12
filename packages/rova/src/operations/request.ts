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
import * as Arr from "effect/Array"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import type * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Schema from "effect/Schema"
import * as SchemaIssue from "effect/SchemaIssue"
import { HOST, type Options } from "../Config.ts"
import { isRetryable, TransportError, UnknownAddress, type UpstreamError, UpstreamDecodeError, UpstreamHttpError } from "../errors.ts"
import type { Policy } from "../Retry.ts"
import { GripInvalidAddressBody, UnknownAddressBody } from "../schemas/Wire.ts"

/**
 * Where a decoded response broke the schema, without any value from it: the
 * schema's own messages quote the input, which can be an address.
 */
const describeIssue = SchemaIssue.makeFormatterStandardSchemaV1({
  leafHook: (issue) => issue._tag,
  checkHook: () => "failed a check"
})
export const issueOf = (error: Schema.SchemaError): string =>
  Arr.map(describeIssue(error.issue).issues, (i) => `${(i.path ?? []).map(String).join(".") || "(root)"}: ${i.message}`)
    .join("; ")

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

const retryAfterSeconds = (value: string | undefined): number | null =>
  value !== undefined && /^\d+$/.test(value.trim()) ? Number(value) : null

const isJson = (response: HttpClientResponse.HttpClientResponse): boolean =>
  (response.headers["content-type"] ?? "").startsWith("application/json")

const notJson = (operation: string) => () => new UpstreamDecodeError({ operation, issue: "the body is not JSON" })

/** The JSON body of an accepted response, or the "unknown address" answer. */
const answer = (operation: string) =>
(
  response: HttpClientResponse.HttpClientResponse
): Effect.Effect<Answer, UpstreamError> => {
  const httpError = new UpstreamHttpError({
    operation,
    status: response.status,
    retryAfterSeconds: retryAfterSeconds(response.headers["retry-after"])
  })
  if (response.status === 200) {
    return isJson(response)
      ? Effect.map(Effect.mapError(response.json, notJson(operation)), (body) => Answer.Json({ body }))
      : Effect.fail(notJson(operation)())
  }
  if (response.status === 204) return Effect.succeed(Answer.NoContent())
  if ((response.status === 404 || response.status === 500) && isJson(response)) {
    // Only ROVA's own "unknown address" answers mean unknown; any other 404 or 500 is an error.
    const unknown = response.status === 404 ? Schema.is(UnknownAddressBody) : Schema.is(GripInvalidAddressBody)
    return response.json.pipe(
      Effect.mapError(notJson(operation)),
      Effect.flatMap((body) => unknown(body) ? Effect.succeed(Answer.Unknown()) : Effect.fail(httpError))
    )
  }
  return Effect.fail(httpError)
}

/** Builds the requester once per layer. */
export const makeRequester = (client: HttpClient.HttpClient, options: Options, policy: Policy): Requester => {
  const api = client.pipe(
    HttpClient.mapRequest(Function.flow(
      HttpClientRequest.prependUrl(HOST),
      HttpClientRequest.setHeaders({ "User-Agent": options.userAgent, Accept: "application/json" })
    )),
    // Never follow a redirect: the host is fixed. And no client spans: they would record the URL.
    HttpClient.transformResponse(Function.flow(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
      Effect.provideService(HttpClient.TracerDisabledWhen, () => true)
    ))
  )
  return (operation, path, params) => {
    const timedOut = () =>
      new TransportError({ operation, reason: "timeout", detail: `no response within ${options.requestTimeout.toString()}` })
    return api.get(path, { urlParams: params }).pipe(
      Effect.catchTag("HttpClientError", (error) =>
        Effect.fail(new TransportError({ operation, reason: "network", detail: error.reason._tag }))),
      Effect.flatMap(answer(operation)),
      Effect.timeoutOrElse({ duration: options.requestTimeout, orElse: () => Effect.fail(timedOut()) }),
      Effect.tapError((error) =>
        Effect.logDebug("rova request failed").pipe(Effect.annotateLogs({ operation, error: error._tag }))
      ),
      Effect.retry({ schedule: policy, while: isRetryable }),
      Effect.withSpan(`Rova.http.${operation}`)
    )
  }
}

/** Decodes a JSON body, naming where it broke but never quoting it. */
export const decode = <A>(schema: Schema.Decoder<A>, operation: string) =>
(body: unknown): Effect.Effect<A, UpstreamDecodeError> =>
  Schema.decodeUnknownEffect(schema)(body).pipe(
    Effect.mapError((error) => new UpstreamDecodeError({ operation, issue: issueOf(error) }))
  )

/** The JSON of an answer that must hold JSON: "unknown address" is its own error, an empty answer unreadable. */
export const jsonOf = (operation: string) => (answered: Answer): Effect.Effect<unknown, UpstreamDecodeError | UnknownAddress> =>
  Answer.$match(answered, {
    Json: ({ body }) => Effect.succeed(body),
    NoContent: () => Effect.fail(new UpstreamDecodeError({ operation, issue: "an empty answer" })),
    Unknown: () => Effect.fail(new UnknownAddress({ operation }))
  })
