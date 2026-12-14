/**
 * One command to Afvalinfolijn's API, end to end. Internal to the SDK.
 *
 * The client is the injected `HttpClient`, narrowed with its own combinators:
 * every request goes to the fixed host with the SDK's headers, redirects are
 * never followed, and the client's own tracing is off. The address travels in
 * the body, not the URL, but the SDK's span records no address and no GSD id
 * either.
 *
 * Every command is a `POST /` with one JSON body. An answer is accepted only
 * as a 200 JSON body whose `response.ResponseCode` is `"00"`; every other
 * status, a body that is not JSON, and any other code is an upstream error,
 * so an outage or a changed API is never read as "not found" or "no
 * pickups". Transient failures are retried by the policy, as a whole: request
 * and body.
 */
import { Upstream } from "@kliko/core"
import * as Effect from "effect/Effect"
import * as HttpBody from "effect/http/HttpBody"
import type * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Schema from "effect/Schema"
import { HOST, type Options } from "../Config.ts"
import { isRetryable, TransportError, type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import type { Policy } from "../Retry.ts"
import { OK, Status } from "../schemas/Wire.ts"

/** Where a decoded response broke the schema, without any value from it. */
export const issueOf = Upstream.issueOf

/** The `info` of a command: postcode and number for command 1, GSD's ids for 3 and 4. */
export type Info = Readonly<Record<string, string | number>>

/** One command: its number and `info`; the answer as decoded JSON, after its code said OK. */
export type Requester = (operation: string, cmd: number, info: Info) => Effect.Effect<unknown, UpstreamError>

/** Decodes a JSON body, naming where it broke but never quoting it. */
export const decode = <A>(schema: Schema.Decoder<A>, operation: string) => (body: unknown): Effect.Effect<A, UpstreamDecodeError> =>
  Schema.decodeUnknownEffect(schema)(body).pipe(
    Effect.mapError((error) => new UpstreamDecodeError({ operation, issue: issueOf(error) }))
  )

const isJson = (response: HttpClientResponse.HttpClientResponse): boolean =>
  (response.headers["content-type"] ?? "").startsWith("application/json")

const Answered = Schema.Struct({ response: Status })

/** The body of a 200 JSON answer whose code is OK; anything else fails. */
const answer = (operation: string) => (response: HttpClientResponse.HttpClientResponse): Effect.Effect<unknown, UpstreamError> => {
  if (response.status !== 200) return Effect.flatMap(Upstream.httpError(operation, response), Effect.fail)
  if (!isJson(response)) return Effect.fail(new UpstreamDecodeError({ operation, issue: "the body is not JSON" }))
  return Upstream.readJson(operation, response).pipe(
    Effect.flatMap((body) =>
      decode(Answered, operation)(body).pipe(
        Effect.flatMap(({ response: status }) =>
          status.ResponseCode === OK
            ? Effect.succeed(body)
            : Effect.fail(new UpstreamDecodeError({ operation, issue: "the answer's ResponseCode is not OK" }))
        )
      )
    )
  )
}

/** Builds the requester once per layer. */
export const makeRequester = (client: HttpClient.HttpClient, options: Options, policy: Policy): Requester => {
  // Fixed host, no redirects followed, no client spans.
  const api = Upstream.guard(client, {
    host: HOST,
    headers: { "User-Agent": options.userAgent, Accept: "application/json" }
  })
  return (operation, cmd, info) => {
    const timedOut = () =>
      new TransportError({ operation, reason: "timeout", detail: `no response within ${options.requestTimeout.toString()}` })
    const body = HttpBody.text(JSON.stringify({ Request: { cmd, info } }), "application/json")
    return api.post("/", { body }).pipe(
      Effect.catchTag("HttpClientError", (error) =>
        Effect.fail(new TransportError({ operation, reason: "network", detail: error.reason._tag }))),
      Effect.flatMap(answer(operation)),
      Effect.timeoutOrElse({ duration: options.requestTimeout, orElse: () => Effect.fail(timedOut()) }),
      Effect.tapError((error) => Effect.logDebug("afvalinfolijn request failed").pipe(Effect.annotateLogs({ operation, error: error._tag }))),
      Effect.retry({ schedule: policy, while: isRetryable }),
      Effect.withSpan(`Afvalinfolijn.http.${operation}`)
    )
  }
}
