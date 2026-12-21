import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientError from "effect/http/HttpClientError"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as Ref from "effect/Ref"
import { type Collector, Testing as CoreTesting } from "@kliko/core"
import * as Arr from "effect/Array"
import { collectorsFor, Tenant, Testing, Ximmio } from "../src/index.ts"

export type Reply =
  | { readonly json: unknown; readonly status?: number }
  | { readonly text: string; readonly status?: number; readonly headers?: Readonly<Record<string, string>> }
  | { readonly transportError: true }
  | { readonly hang: true }

export interface Recorded {
  readonly url: string
  readonly headers: Readonly<Record<string, string>>
  readonly body: string
  /** The redirect mode a fetch-based client would use. */
  readonly redirect: string
}

/**
 * An `HttpClient` that replies with `replies[n]` to the n-th request (the last
 * one repeats) and records each request.
 */
export const scripted = (replies: ReadonlyArray<Reply>, options: Parameters<typeof Ximmio.layerWith>[0] = {}) =>
  Effect.gen(function*() {
    const requests = yield* Ref.make<ReadonlyArray<Recorded>>([])
    const client = HttpClient.make((request: HttpClientRequest.HttpClientRequest, url, _signal, fiber) =>
      Effect.gen(function*() {
        const seen = yield* Ref.updateAndGet(requests, (all) => [
          ...all,
          {
            url: url.toString(),
            headers: request.headers,
            body: request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "",
            redirect: Context.getOrUndefined(fiber.context, FetchHttpClient.RequestInit)?.redirect ?? "follow"
          }
        ])
        const reply = replies[Math.min(seen.length, replies.length) - 1] ?? { json: null }
        if ("transportError" in reply) {
          return yield* new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request, description: "connection reset" })
          })
        }
        if ("hang" in reply) return yield* Effect.never
        const response: HttpClientResponse.HttpClientResponse = "json" in reply
          ? Testing.jsonResponse(request, reply.status ?? 200, reply.json)
          : reply.headers === undefined
          ? Testing.textResponse(request, reply.status ?? 200, reply.text)
          : HttpClientResponse.fromWeb(request, new Response(reply.text, { status: reply.status ?? 200, headers: reply.headers }))
        return response
      })
    )
    const layer = Ximmio.layerWith(options).pipe(
      Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
      Layer.provide(CoreTesting.layerRegister({}))
    )
    return { layer, requests: Ref.get(requests) }
  })

/** Twente Milieu: the tenant the fixtures were recorded against. */
export const twente = Tenant.tenants[0]

export const defaultCompanyCode = twente.companyCode

/** Twente Milieu's SDK operations. */
export const twenteApi = Effect.map(Effect.service(Ximmio), (sdk) => sdk.forTenant(twente))

/** Twente Milieu as a `WasteCollector`. */
export const twenteCollector: Effect.Effect<Collector.WasteCollector, never, Ximmio> = Effect.map(
  collectorsFor([twente]),
  Arr.headNonEmpty
)
