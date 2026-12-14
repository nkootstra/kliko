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
import type * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import type * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Schema from "effect/Schema"
import { HOST, type Options } from "../Config.ts"
import { isRetryable, TransportError, type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import type { Policy } from "../Retry.ts"
import { type Command, RequestBody } from "../schemas/Wire.ts"

/** Where a decoded response broke the schema, without any value from it. */
export const issueOf = Upstream.issueOf

/** One command: its number and `info`, and the schema of its answer (which holds `ResponseCode: "00"`); the answer, decoded once. */
export type Requester = <A>(
  operation: string,
  request: RequestBody["Request"],
  answer: Schema.Decoder<A>
) => Effect.Effect<A, UpstreamError>

/** A command's request, `info` as its number needs. */
export const command = (cmd: Command, info: RequestBody["Request"]["info"]): RequestBody["Request"] => ({ cmd, info })

const isJson = (response: HttpClientResponse.HttpClientResponse): boolean =>
  (response.headers["content-type"] ?? "").startsWith("application/json")

/** A 200 JSON answer, decoded with its schema (code `"00"` included), naming where it broke but never quoting it; anything else fails. */
const answer = <A>(operation: string, schema: Schema.Decoder<A>) =>
(response: HttpClientResponse.HttpClientResponse): Effect.Effect<A, UpstreamError> => {
  if (response.status !== 200) return Effect.flatMap(Upstream.httpError(operation, response), Effect.fail)
  if (!isJson(response)) return Effect.fail(new UpstreamDecodeError({ operation, issue: "the body is not JSON" }))
  return Upstream.readJson(operation, response).pipe(
    Effect.flatMap((body) => Schema.decodeUnknownEffect(schema)(body)),
    Effect.catchTag("SchemaError", (error) => Effect.fail(new UpstreamDecodeError({ operation, issue: issueOf(error) })))
  )
}

/** Builds the requester once per layer. */
export const makeRequester = (client: HttpClient.HttpClient, options: Options, policy: Policy): Requester => {
  // Fixed host, no redirects followed, no client spans.
  const api = Upstream.guard(client, {
    host: HOST,
    headers: { "User-Agent": options.userAgent, Accept: "application/json" }
  })
  return <A>(operation: string, request: RequestBody["Request"], schema: Schema.Decoder<A>) => {
    const timedOut = () =>
      new TransportError({ operation, reason: "timeout", detail: `no response within ${options.requestTimeout.toString()}` })
    return HttpClientRequest.post("/").pipe(
      HttpClientRequest.schemaBodyJson(RequestBody)({ Request: request }),
      // Encoding a body the SDK built itself from strings and integers cannot fail; if it ever does, that is a bug.
      Effect.orDie,
      Effect.flatMap((built) => api.execute(built)),
      Effect.catchTag("HttpClientError", (error) =>
        Effect.fail(new TransportError({ operation, reason: "network", detail: error.reason._tag }))),
      Effect.flatMap(answer(operation, schema)),
      Effect.timeoutOrElse({ duration: options.requestTimeout, orElse: () => Effect.fail(timedOut()) }),
      Effect.tapError((error) => Effect.logDebug("afvalinfolijn request failed").pipe(Effect.annotateLogs({ operation, error: error._tag }))),
      Effect.retry({ schedule: policy, while: isRetryable }),
      Effect.withSpan(`Afvalinfolijn.http.${operation}`)
    )
  }
}
