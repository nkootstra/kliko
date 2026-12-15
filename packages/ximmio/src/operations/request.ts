/**
 * One upstream call, end to end: encode, send with a timeout, classify the
 * status, decode the envelope, check `status`, retry what `isRetryable`
 * accepts (`Upstream.send`).
 * Internal to the SDK.
 */
import { Upstream } from "@kliko/core"
import * as Effect from "effect/Effect"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import type * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import type * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Schema from "effect/Schema"
import type { Options } from "../Config.ts"
import {
  describeMessageCode,
  isRetryable,
  issueOf,
  type UpstreamError,
  UpstreamDecodeError,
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
 * Builds the caller once per layer: the `HttpClient` and options are fixed,
 * the retry policy is fixed when the client is built (see `Retry.layer`).
 *
 * Every call goes through `Upstream.send`, like every other SDK: a timeout per
 * attempt, a debug log per failed attempt, and only what `isRetryable` accepts
 * retried (never a `status: false` reply, nor a 429 or 503 whose `Retry-After`
 * asks for more than 3 s), within `Upstream.budgeted`'s limit.
 */
export const makeCaller = (client: HttpClient.HttpClient, options: Options, policy: Policy) =>
<Req, Item>(call: Call<Req, Item>): Effect.Effect<ReadonlyArray<Item>, UpstreamError> =>
  Effect.gen(function*() {
    const request = yield* HttpClientRequest.post(`${call.host}/api/${call.path}`).pipe(
      HttpClientRequest.setHeader("User-Agent", options.userAgent),
      HttpClientRequest.acceptJson,
      HttpClientRequest.schemaBodyJson(call.request)(call.body),
      // Encoding a struct of strings the SDK built itself cannot fail; if it
      // ever does, that is a bug, not an upstream condition.
      Effect.orDie
    )

    // Not `Upstream.guard`: the host is the tenant's, from the registry, per call (guard fixes one),
    // and Ximmio's URLs hold no address, so the client keeps its own span.
    // Never follow a redirect: a 307/308 would re-send the address to whatever host it names,
    // past the tenant allowlist.
    const execute = client.execute(request).pipe(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" })
    )

    return yield* Upstream.send<ReadonlyArray<Item>, UpstreamError, never, never>(execute, (response) => read(call, response), {
      operation: call.operation,
      timeout: options.requestTimeout,
      policy,
      retryable: isRetryable,
      log: "ximmio upstream call failed",
      span: `Ximmio.http.${call.operation}`
    })
  })

/** A response as the call's items, or the failure it carries: a non-2xx status, an unreadable body, or `status: false`. */
const read = <Req, Item>(
  call: Call<Req, Item>,
  response: HttpClientResponse.HttpClientResponse
): Effect.Effect<ReadonlyArray<Item>, UpstreamError> =>
  Effect.gen(function*() {
    const text = yield* (response.status < 200 || response.status >= 300
      ? Effect.flatMap(Upstream.httpError(call.operation, response), Effect.fail)
      : Upstream.readText(call.operation, response))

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

export type Caller = ReturnType<typeof makeCaller>
