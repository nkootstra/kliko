/**
 * One upstream call, end to end: send a GET with a timeout, refuse redirects,
 * classify the status, decode the JSON body, retry what is transient.
 * Internal to the SDK.
 */
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as Schema from "effect/Schema"
import * as SchemaIssue from "effect/SchemaIssue"
import type { Options } from "../Config.ts"
import { isRetryable, TransportError, type UpstreamError, UpstreamDecodeError, UpstreamHttpError } from "../errors.ts"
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
 * Where a decoded response broke the schema, without any value from it: the
 * schema's own messages quote the input, which can be an address.
 */
const describeIssue = SchemaIssue.makeFormatterStandardSchemaV1({
  leafHook: (issue) => issue._tag,
  checkHook: () => "failed a check"
})
const issueOf = (error: Schema.SchemaError): string =>
  Arr.map(describeIssue(error.issue).issues, (i) => `${(i.path ?? []).map(String).join(".") || "(root)"}: ${i.message}`).join("; ")

/** `Retry-After` in whole seconds, when upstream sent a number. */
const retryAfterSeconds = (headers: Readonly<Record<string, string>>): number | null => {
  const value = Number(headers["retry-after"] ?? "")
  return Number.isFinite(value) && value >= 0 && headers["retry-after"]?.trim() !== "" ? value : null
}

/**
 * Builds the caller once per layer: the `HttpClient`, options and retry
 * policy are fixed when the client is built.
 */
export const makeCaller = (client: HttpClient.HttpClient, options: Options, policy: Policy) => {
  const send = <A>(call: Call<A>): Effect.Effect<A, UpstreamError> =>
    Effect.gen(function*() {
      const request = HttpClientRequest.get(`${call.host}${call.path}`).pipe(
        HttpClientRequest.setHeader("User-Agent", options.userAgent),
        HttpClientRequest.acceptJson
      )

      const { status, text, headers } = yield* client.execute(request).pipe(
        Effect.flatMap((response) =>
          Effect.map(response.text, (text) => ({ status: response.status, text, headers: response.headers }))
        ),
        // Never follow a redirect: the hosts are an allowlist, and a deployment
        // that moved must be verified again before addresses go to it.
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
        // The path carries the postcode and number: the HTTP client's own spans would record it.
        Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
        Effect.timeout(options.requestTimeout),
        Effect.catchTags({
          HttpClientError: (error) =>
            Effect.fail(new TransportError({ operation: call.operation, reason: "network", detail: error.reason._tag })),
          TimeoutError: () =>
            Effect.fail(
              new TransportError({
                operation: call.operation,
                reason: "timeout",
                detail: `no response within ${options.requestTimeout.toString()}`
              })
            )
        })
      )

      if (status < 200 || status >= 300) {
        return yield* new UpstreamHttpError({
          operation: call.operation,
          status,
          retryAfterSeconds: retryAfterSeconds(headers)
        })
      }

      return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(call.response))(text).pipe(
        Effect.mapError((error) =>
          new UpstreamDecodeError({
            operation: call.operation,
            issue: issueOf(error)
          })
        )
      )
    })

  return <A>(call: Call<A>): Effect.Effect<A, UpstreamError> =>
    send(call).pipe(
      Effect.tapError((error) =>
        Effect.logDebug("opzet upstream call failed").pipe(
          Effect.annotateLogs({ operation: call.operation, error: error._tag, retryable: isRetryable(error) })
        )
      ),
      Effect.retry({ schedule: policy, while: isRetryable }),
      Effect.withSpan(`Opzet.http.${call.operation}`)
    )
}

export type Caller = ReturnType<typeof makeCaller>
