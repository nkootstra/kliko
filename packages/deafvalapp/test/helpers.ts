import { AddressRegister, Testing as CoreTesting } from "@kliko/core"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientError from "effect/http/HttpClientError"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as Ref from "effect/Ref"
import { DeAfvalApp, Retry, Testing } from "../src/index.ts"

export type Reply =
  | { readonly fake: Testing.FakeDeAfvalApp }
  | { readonly text: string; readonly status?: number; readonly headers?: Readonly<Record<string, string>> }
  | { readonly transportError: true }
  | { readonly hang: true }

export interface Seen {
  readonly url: string
  readonly redirect: string
  readonly tracerDisabled: boolean
  readonly userAgent: string
}

/**
 * The SDK over an `HttpClient` that replies with `replies[n]` to the n-th
 * request (the last one repeats), recording what each request looked like,
 * and over the in-memory register (which the test can switch off).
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
          userAgent: request.headers["user-agent"] ?? ""
        }])
        const reply = replies[Math.min(all.length, replies.length) - 1] ?? { text: "" }
        if ("transportError" in reply) {
          return yield* new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request, description: "connection reset" })
          })
        }
        if ("hang" in reply) return yield* Effect.never
        if ("fake" in reply) return yield* Testing.respond(reply.fake)(request, url)
        return HttpClientResponse.fromWeb(request, new Response(reply.text, { status: reply.status ?? 200, headers: { ...reply.headers } }))
      })
    )
    const register = yield* CoreTesting.makeRegister()
    const layer = DeAfvalApp.layerWith({}).pipe(
      Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
      Layer.provide(Layer.succeed(AddressRegister.AddressRegister, register)),
      Layer.provide(Retry.layer(policy))
    )
    return { layer, seen: Ref.get(seen), register }
  })
