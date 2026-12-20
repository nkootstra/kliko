import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientError from "effect/http/HttpClientError"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as Ref from "effect/Ref"
import type * as Retry from "../src/Retry.ts"
import { AddressRegister, Testing as CoreTesting } from "@kliko/core"
import { MijnAfvalwijzer, Retry as RetryModule, Testing } from "../src/index.ts"

export type Reply =
  | { readonly page: Testing.FakePage; readonly path?: string }
  | { readonly text: string; readonly status?: number; readonly headers?: Readonly<Record<string, string>> }
  | { readonly body: ReadableStream<Uint8Array> }
  | { readonly transportError: true }
  | { readonly hang: true }

export interface Seen {
  readonly url: string
  readonly redirect: string
  readonly tracerDisabled: boolean
  readonly userAgent: string
}

/**
 * An `HttpClient` that replies with `replies[n]` to the n-th request (the last
 * one repeats) and records what each request looked like.
 */
export const scripted = (replies: ReadonlyArray<Reply>, policy?: Retry.Policy, register?: AddressRegister.Interface) =>
  Effect.gen(function*() {
    const seen = yield* Ref.make<ReadonlyArray<Seen>>([])
    const client = HttpClient.make((request: HttpClientRequest.HttpClientRequest, url, _signal, fiber) =>
      Effect.gen(function*() {
        const init = Context.getOrUndefined(fiber.context, FetchHttpClient.RequestInit)
        const all = yield* Ref.updateAndGet(seen, (list) => [...list, {
          url: url.toString(),
          redirect: init?.redirect ?? "follow",
          tracerDisabled: fiber.getRef(HttpClient.TracerDisabledWhen)(request),
          userAgent: request.headers["user-agent"] ?? ""
        }])
        const reply = replies[Math.min(all.length, replies.length) - 1] ?? { text: "" }
        if ("transportError" in reply) {
          return yield* new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request, description: "connection reset" })
          })
        }
        if ("hang" in reply) return yield* Effect.never
        if ("body" in reply) {
          return HttpClientResponse.fromWeb(
            request,
            new Response(reply.body, { status: 200, headers: { "content-type": "text/html; charset=UTF-8" } })
          )
        }
        if ("page" in reply) {
          return Testing.textResponse(request, 200, Testing.renderPage(reply.path ?? url.pathname, reply.page))
        }
        return Testing.textResponse(request, reply.status ?? 200, reply.text, reply.headers)
      })
    )
    const sdk = MijnAfvalwijzer.layerWith({}).pipe(
      Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
      Layer.provide(register === undefined ? CoreTesting.layerRegister({}) : Layer.succeed(AddressRegister.AddressRegister, register))
    )
    const layer = policy === undefined ? sdk : sdk.pipe(Layer.provide(RetryModule.layer(policy)))
    return { layer, seen: Ref.get(seen) }
  })

export const testPage: Testing.FakePage = { street: "Teststraat", town: "TESTDORP", entries: Testing.defaultEntries }
