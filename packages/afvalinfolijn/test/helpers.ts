import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientError from "effect/http/HttpClientError"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as Ref from "effect/Ref"
import * as Match from "effect/Match"
import { Afvalinfolijn, Retry, Testing } from "../src/index.ts"

export type Reply =
  | { readonly fake: Testing.FakeAfvalinfolijn }
  /** A reply per command (`cmd` in the body), for requests that run together. */
  | { readonly byCommand: Readonly<Record<number, Reply>> }
  | { readonly json: unknown; readonly status?: number; readonly headers?: Readonly<Record<string, string>> }
  | { readonly text: string; readonly status?: number; readonly headers?: Readonly<Record<string, string>> }
  | { readonly transportError: true }
  | { readonly hang: true }

export interface Seen {
  readonly url: string
  readonly redirect: string
  readonly tracerDisabled: boolean
  readonly userAgent: string
  readonly method: string
  readonly contentType: string
  /** The JSON body sent. */
  readonly body: string
}

/**
 * An `HttpClient` that replies with `replies[n]` to the n-th request (the last
 * one repeats) and records what each request looked like.
 */
export const scripted = (replies: ReadonlyArray<Reply>, policy: Retry.Policy = Retry.noRetries) =>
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
          method: request.method,
          contentType: Match.value(request.body).pipe(Match.tag("Uint8Array", (b) => b.contentType), Match.orElse(() => "")),
          body: Match.value(request.body).pipe(Match.tag("Uint8Array", (b) => new TextDecoder().decode(b.body)), Match.orElse(() => ""))
        }])
        const scriptedReply = replies[Math.min(all.length, replies.length) - 1] ?? { text: "" }
        const cmd = Number(/"cmd":(\d+)/.exec(all[all.length - 1]?.body ?? "")?.[1] ?? "0")
        const reply: Reply = "byCommand" in scriptedReply ? scriptedReply.byCommand[cmd] ?? { text: "" } : scriptedReply
        if ("byCommand" in reply) return yield* Effect.die("nested byCommand")
        if ("transportError" in reply) {
          return yield* new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request, description: "connection reset" })
          })
        }
        if ("hang" in reply) return yield* Effect.never
        if ("fake" in reply) return yield* Testing.respond(reply.fake)(request, url)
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
    const layer = Afvalinfolijn.layerWith({}).pipe(
      Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
      Layer.provide(Retry.layer(policy))
    )
    return { layer, seen: Ref.get(seen) }
  })
