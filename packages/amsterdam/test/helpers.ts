import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientError from "effect/http/HttpClientError"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import * as Ref from "effect/Ref"
import { Amsterdam, Retry, Testing } from "../src/index.ts"

export type Reply =
  | { readonly table: Testing.FakeAmsterdam }
  | { readonly json: unknown; readonly status?: number; readonly headers?: Readonly<Record<string, string>> }
  | { readonly text: string; readonly status?: number; readonly headers?: Readonly<Record<string, string>> }
  | { readonly transportError: true }
  | { readonly hang: true }

export interface Seen {
  readonly url: string
  readonly redirect: string
  readonly tracerDisabled: boolean
  readonly userAgent: string
  readonly apiKey: string | null
}

/**
 * An `HttpClient` that replies with `replies[n]` to the n-th request (the last
 * one repeats) and records what each request looked like.
 */
export const scripted = (
  replies: ReadonlyArray<Reply>,
  options: { readonly policy?: Retry.Policy; readonly apiKey?: string } = {}
) =>
  Effect.gen(function*() {
    const seen = yield* Ref.make<ReadonlyArray<Seen>>([])
    const client = HttpClient.make((request: HttpClientRequest.HttpClientRequest, url, _signal, fiber) =>
      Effect.gen(function*() {
        const init = Context.getOrUndefined(fiber.context, FetchHttpClient.RequestInit)
        const all = yield* Ref.updateAndGet(seen, (list) => [...list, {
          url: url.toString(),
          redirect: init?.redirect ?? "follow",
          tracerDisabled: fiber.getRef(HttpClient.TracerDisabledWhen)(request),
          userAgent: request.headers["user-agent"] ?? "",
          apiKey: request.headers["x-api-key"] ?? null
        }])
        const reply = replies[Math.min(all.length, replies.length) - 1] ?? { text: "" }
        if ("transportError" in reply) {
          return yield* new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request, description: "connection reset" })
          })
        }
        if ("hang" in reply) return yield* Effect.never
        if ("table" in reply) return yield* Testing.respond(reply.table)(request, url)
        if ("json" in reply) {
          return HttpClientResponse.fromWeb(request, new Response(JSON.stringify(reply.json), {
            status: reply.status ?? 200,
            headers: { "content-type": "application/hal+json", ...reply.headers }
          }))
        }
        return HttpClientResponse.fromWeb(request, new Response(reply.text, {
          status: reply.status ?? 200,
          headers: { "content-type": "text/html", ...reply.headers }
        }))
      })
    )
    const layer = Amsterdam.layerWith({
      apiKey: options.apiKey === undefined ? Option.none() : Option.some(Redacted.make(options.apiKey))
    }).pipe(
      Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
      Layer.provide(Retry.layer(options.policy ?? Retry.noRetries))
    )
    return { layer, seen: Ref.get(seen) }
  })
