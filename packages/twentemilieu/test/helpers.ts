import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientError from "effect/http/HttpClientError"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import type * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as Ref from "effect/Ref"
import { TwenteMilieu, TwenteMilieuConfig, Testing } from "../src/index.ts"

export type Reply =
  | { readonly json: unknown; readonly status?: number }
  | { readonly text: string; readonly status?: number }
  | { readonly transportError: true }
  | { readonly hang: true }

export interface Recorded {
  readonly url: string
  readonly headers: Readonly<Record<string, string>>
  readonly body: string
}

/**
 * An `HttpClient` that replies with `replies[n]` to the n-th request (the last
 * one repeats) and records each request.
 */
export const scripted = (replies: ReadonlyArray<Reply>) =>
  Effect.gen(function*() {
    const requests = yield* Ref.make<ReadonlyArray<Recorded>>([])
    const client = HttpClient.make((request: HttpClientRequest.HttpClientRequest, url) =>
      Effect.gen(function*() {
        const seen = yield* Ref.updateAndGet(requests, (all) => [
          ...all,
          {
            url: url.toString(),
            headers: request.headers,
            body: request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : ""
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
          : Testing.textResponse(request, reply.status ?? 200, reply.text)
        return response
      })
    )
    const layer = TwenteMilieu.layerWith({}).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, client)))
    return { layer, requests: Ref.get(requests) }
  })

export const defaultCompanyCode = TwenteMilieuConfig.DEFAULT_COMPANY_CODE
