/**
 * One call to Rd4's calendar API, end to end. Internal to the SDK.
 *
 * The client is the injected `HttpClient`, narrowed with its own combinators:
 * every request goes to the fixed host with the SDK's headers, redirects are
 * never followed, and the client's own tracing is off (its spans would record
 * the URL, whose query is the address). The SDK's span records no address.
 *
 * A response is accepted only as JSON: a 200 calendar, or a 422 with one of
 * Rd4's two known refusals ("no such address", "no calendar for this year").
 * Every other status, and a 422 with any other message (a validation failure,
 * new wording), is an upstream error, so an outage or a changed API is never
 * read as "not found" or "not published". Transient failures are retried by
 * the policy, as a whole: request and body.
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
import { BASE_PATH, HOST, type Options } from "../Config.ts"
import { isRetryable, TransportError, type UpstreamError, UpstreamDecodeError, UpstreamHttpError } from "../errors.ts"
import type { Policy } from "../Retry.ts"
import { CalendarResponse, refusalOf, RefusalBody } from "../schemas/Wire.ts"

/**
 * Where a decoded response broke the schema, without any value from it: the
 * schema's own messages quote the input.
 */
const describeIssue = SchemaIssue.makeFormatterStandardSchemaV1({
  leafHook: (issue) => issue._tag,
  checkHook: () => "failed a check"
})
export const issueOf = (error: Schema.SchemaError): string =>
  Arr.map(describeIssue(error.issue).issues, (i) => `${(i.path ?? []).map(String).join(".") || "(root)"}: ${i.message}`)
    .join("; ")

/** What an accepted response held: a calendar year, or one of Rd4's two refusals. */
export type Answer = Data.TaggedEnum<{
  Calendar: { readonly calendar: CalendarResponse }
  NoAddress: {}
  NoYear: {}
}>
export const Answer = Data.taggedEnum<Answer>()

/** One GET: a path under the API prefix and its query parameters. */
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

/** Decodes a JSON body, naming where it broke but never quoting it. */
export const decode = <A>(schema: Schema.Decoder<A>, operation: string) => (body: unknown): Effect.Effect<A, UpstreamDecodeError> =>
  Schema.decodeUnknownEffect(schema)(body).pipe(
    Effect.mapError((error) => new UpstreamDecodeError({ operation, issue: issueOf(error) }))
  )

/** The calendar of a 200, or the refusal of a 422; anything else fails. */
const answer = (operation: string) => (response: HttpClientResponse.HttpClientResponse): Effect.Effect<Answer, UpstreamError> => {
  const httpError = new UpstreamHttpError({
    operation,
    status: response.status,
    retryAfterSeconds: retryAfterSeconds(response.headers["retry-after"])
  })
  if (response.status === 200) {
    return isJson(response)
      ? response.json.pipe(
        Effect.mapError(notJson(operation)),
        Effect.flatMap(decode(CalendarResponse, operation)),
        Effect.map((calendar) => Answer.Calendar({ calendar }))
      )
      : Effect.fail(notJson(operation)())
  }
  if (response.status === 422 && isJson(response)) {
    return response.json.pipe(
      Effect.mapError(notJson(operation)),
      Effect.flatMap((body): Effect.Effect<Answer, UpstreamHttpError> => {
        const refusal = Schema.is(RefusalBody)(body) ? refusalOf(body) : null
        return refusal === "NoAddress"
          ? Effect.succeed(Answer.NoAddress())
          : refusal === "NoYear"
          ? Effect.succeed(Answer.NoYear())
          : Effect.fail(httpError)
      })
    )
  }
  return Effect.fail(httpError)
}

/** Builds the requester once per layer. */
export const makeRequester = (client: HttpClient.HttpClient, options: Options, policy: Policy): Requester => {
  const api = client.pipe(
    HttpClient.mapRequest(Function.flow(
      HttpClientRequest.prependUrl(`${HOST}${BASE_PATH}`),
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
      Effect.tapError((error) => Effect.logDebug("rd4 request failed").pipe(Effect.annotateLogs({ operation, error: error._tag }))),
      Effect.retry({ schedule: policy, while: isRetryable }),
      Effect.withSpan(`Rd4.http.${operation}`)
    )
  }
}
