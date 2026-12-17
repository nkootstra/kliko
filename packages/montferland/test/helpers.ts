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
import { Montferland, Retry, Testing } from "../src/index.ts"

export type Reply =
  | { readonly montferland: Testing.FakeMontferland }
  | { readonly json: unknown; readonly status?: number; readonly headers?: Readonly<Record<string, string>> }
  | { readonly text: string; readonly status?: number; readonly headers?: Readonly<Record<string, string>> }
  | { readonly transportError: true }
  | { readonly hang: true }

export interface Seen {
  readonly method: string
  readonly url: string
  readonly redirect: string
  readonly tracerDisabled: boolean
  readonly userAgent: string
  readonly key: string | undefined
}

/**
 * An `HttpClient` that replies with `replies[n]` to the n-th request (the last
 * one repeats) and records what each request looked like, under the SDK with
 * the fake key set (or `apiKey` when given).
 */
export const scripted = (
  replies: ReadonlyArray<Reply>,
  policy: Retry.Policy = Retry.noRetries,
  apiKey: Option.Option<Redacted.Redacted<string>> = Option.some(Redacted.make(Testing.FAKE_API_KEY))
) =>
  Effect.gen(function*() {
    const seen = yield* Ref.make<ReadonlyArray<Seen>>([])
    const client = HttpClient.make((request: HttpClientRequest.HttpClientRequest, url, _signal, fiber) =>
      Effect.gen(function*() {
        const init = Context.getOrUndefined(fiber.context, FetchHttpClient.RequestInit)
        const all = yield* Ref.updateAndGet(seen, (list) => [...list, {
          method: request.method,
          url: url.toString(),
          redirect: init?.redirect ?? "follow",
          tracerDisabled: fiber.getRef(HttpClient.TracerDisabledWhen)(request),
          userAgent: request.headers["user-agent"] ?? "",
          key: request.headers["authtoken"]
        }])
        const reply = replies[Math.min(all.length, replies.length) - 1] ?? { text: "" }
        if ("transportError" in reply) {
          return yield* new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request, description: "connection reset" })
          })
        }
        if ("hang" in reply) return yield* Effect.never
        if ("montferland" in reply) return yield* Testing.respond(reply.montferland)(request, url)
        if ("json" in reply) {
          return HttpClientResponse.fromWeb(request, new Response(JSON.stringify(reply.json), {
            status: reply.status ?? 200,
            headers: { "content-type": "application/json; charset=utf-8", ...reply.headers }
          }))
        }
        return HttpClientResponse.fromWeb(request, new Response(reply.text, {
          status: reply.status ?? 200,
          headers: { "content-type": "text/html", ...reply.headers }
        }))
      })
    )
    const layer = Montferland.layerWith({ apiKey }).pipe(
      Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
      Layer.provide(Retry.layer(policy))
    )
    return { layer, seen: Ref.get(seen) }
  })
