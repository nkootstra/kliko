/**
 * One upstream call, end to end: encode, send with a timeout, classify the
 * status, decode the envelope, check `status`, retry what is transient.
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
import {
  describeMessageCode,
  isTransient,
  TransportError,
  type UpstreamError,
  UpstreamDecodeError,
  UpstreamHttpError,
  UpstreamRejected
} from "../errors.ts"
import type { Policy } from "../Retry.ts"


interface Envelope<Item> {
  readonly status: boolean
  readonly messageCode: number
  readonly userMessage?: { readonly description: string | null } | null
  readonly dataList: ReadonlyArray<Item> | null
}

export interface Call<Req, Item> {
  /** Span and error label, e.g. `fetchAddress`. */
  readonly operation: string
  /** The tenant's host, e.g. `https://wasteapi.ximmio.com`. */
  readonly host: string
  /** Path under `/api`, e.g. `FetchAdress` (sic). */
  readonly path: string
  readonly request: Schema.Codec<Req, Req>
  readonly response: Schema.Decoder<Envelope<Item>>
  readonly body: Req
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

/**
 * Builds the caller once per layer: the `HttpClient` and options are fixed,
 * the retry policy is fixed when the client is built (see `Retry.layer`).
 */
export const makeCaller = (client: HttpClient.HttpClient, options: Options, policy: Policy) => {
  const send = <Req, Item>(call: Call<Req, Item>): Effect.Effect<ReadonlyArray<Item>, UpstreamError> =>
    Effect.gen(function*() {
      const request = yield* HttpClientRequest.post(`${call.host}/api/${call.path}`).pipe(
        HttpClientRequest.setHeader("User-Agent", options.userAgent),
        HttpClientRequest.acceptJson,
        HttpClientRequest.schemaBodyJson(call.request)(call.body),
        // Encoding a struct of strings the SDK built itself cannot fail; if it
        // ever does, that is a bug, not an upstream condition.
        Effect.orDie
      )

      const { status, text } = yield* client.execute(request).pipe(
        Effect.flatMap((response) => Effect.map(response.text, (text) => ({ status: response.status, text }))),
        // Never follow a redirect: a 307/308 would re-send the address to whatever host it names,
        // past the tenant allowlist.
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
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
        return yield* new UpstreamHttpError({ operation: call.operation, status })
      }

      const envelope = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(call.response))(text).pipe(
        Effect.mapError((error) =>
          new UpstreamDecodeError({
            operation: call.operation,
            issue: issueOf(error)
          })
        )
      )

      if (!envelope.status) {
        return yield* new UpstreamRejected({
          operation: call.operation,
          messageCode: envelope.messageCode,
          description: envelope.userMessage?.description ?? null,
          meaning: describeMessageCode(envelope.messageCode)
        })
      }

      return envelope.dataList ?? []
    })

  return <Req, Item>(call: Call<Req, Item>): Effect.Effect<ReadonlyArray<Item>, UpstreamError> =>
    Effect.gen(function*() {
      return yield* send(call).pipe(
        Effect.tapError((error) =>
          Effect.logDebug("ximmio upstream call failed").pipe(
            Effect.annotateLogs({ operation: call.operation, error: error._tag, transient: isTransient(error) })
          )
        ),
        Effect.retry({ schedule: policy, while: isTransient })
      )
    }).pipe(Effect.withSpan(`Ximmio.http.${call.operation}`))
}

export type Caller = ReturnType<typeof makeCaller>
