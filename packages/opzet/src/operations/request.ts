/**
 * One upstream call, end to end: send a GET with a timeout, refuse redirects,
 * classify the status, decode the JSON body, retry what is transient.
 * Internal to the SDK.
 */
import { Upstream } from "@kliko/core"
import * as Effect from "effect/Effect"
import type * as HttpClient from "effect/http/HttpClient"
import * as Schema from "effect/Schema"
import type { Options } from "../Config.ts"
import { isRetryable, type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import type { Policy } from "../Retry.ts"


export interface Call<A> {
  /** Span and error label, e.g. `findAddresses`. */
  readonly operation: string
  /** The deployment's origin, e.g. `https://inzamelkalender.hvcgroep.nl`. */
  readonly host: string
  /** Path under the host, already URL-encoded, e.g. `/rest/adressen/x/afvalstromen`. */
  readonly path: string
  readonly response: Schema.Decoder<A>
}


/**
 * Builds the caller once per layer: the `HttpClient`, options and retry
 * policy are fixed when the client is built.
 */
export const makeCaller = (client: HttpClient.HttpClient, options: Options, policy: Policy) =>
<A>(call: Call<A>): Effect.Effect<A, UpstreamError> =>
  Upstream.send(
    // One deployment's host per call; never follows a redirect (the hosts are an
    // allowlist, and a deployment that moved must be verified again before
    // addresses go to it) and records no client span (the path carries the
    // postcode and number).
    Upstream.guard(client, {
      host: call.host,
      headers: { "User-Agent": options.userAgent, Accept: "application/json" }
    }).get(call.path),
    (response): Effect.Effect<A, UpstreamError> =>
      response.status < 200 || response.status >= 300
        ? Effect.flatMap(Upstream.httpError(call.operation, response), Effect.fail)
        : Upstream.readText(call.operation, response).pipe(
          Effect.flatMap((text) =>
            Schema.decodeUnknownEffect(Schema.fromJsonString(call.response))(text).pipe(
              Effect.mapError((error) => new UpstreamDecodeError({ operation: call.operation, issue: Upstream.issueOf(error) }))
            )
          )
        ),
    {
      operation: call.operation,
      timeout: options.requestTimeout,
      policy,
      retryable: isRetryable,
      log: "opzet upstream call failed",
      span: `Opzet.http.${call.operation}`
    }
  )

export type Caller = ReturnType<typeof makeCaller>
