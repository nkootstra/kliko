import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientError from "effect/http/HttpClientError"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as Ref from "effect/Ref"
import { Montferland, Retry, Testing } from "../src/index.ts"

/** What one request answers: the fake site, or a fixed answer for a path. */
export type Override =
  | { readonly text: string; readonly status?: number; readonly headers?: Readonly<Record<string, string>> }
  | { readonly bytes: Uint8Array; readonly status?: number; readonly headers?: Readonly<Record<string, string>> }
  | { readonly transportError: true }

export interface Seen {
  readonly method: string
  readonly url: string
  readonly redirect: string
  readonly tracerDisabled: boolean
  readonly userAgent: string
  readonly cookie: string
}

/**
 * The fake afvalwijzer under the real SDK, recording what each request looked
 * like. `override(method, path, n)` may replace the n-th answer (counted from 1
 * per method and path) with a fixed one.
 */
export const scripted = (
  options: {
    readonly fake?: Testing.FakeMontferland
    readonly override?: (method: string, path: string, n: number) => Override | undefined
    readonly policy?: Retry.Policy
  } = {}
) =>
  Effect.gen(function*() {
    const seen = yield* Ref.make<ReadonlyArray<Seen>>([])
    const fake = Testing.fakeHttpClient(options.fake)
    const client = HttpClient.make((request: HttpClientRequest.HttpClientRequest, url, _signal, fiber) =>
      Effect.gen(function*() {
        const init = Context.getOrUndefined(fiber.context, FetchHttpClient.RequestInit)
        const all = yield* Ref.updateAndGet(seen, (list) => [...list, {
          method: request.method,
          url: url.toString(),
          redirect: init?.redirect ?? "follow",
          tracerDisabled: fiber.getRef(HttpClient.TracerDisabledWhen)(request),
          userAgent: request.headers["user-agent"] ?? "",
          cookie: request.headers["cookie"] ?? ""
        }])
        const n = all.filter((s) => s.method === request.method && new URL(s.url).pathname === url.pathname).length
        const replaced = options.override?.(request.method, url.pathname, n)
        if (replaced === undefined) return yield* fake.execute(request)
        if ("transportError" in replaced) {
          return yield* new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request, description: "connection reset" })
          })
        }
        const body = "text" in replaced ? replaced.text : new Blob([replaced.bytes.slice()])
        return HttpClientResponse.fromWeb(request, new Response(body, {
          status: replaced.status ?? 200,
          headers: { "content-type": "text/html; charset=utf-8", ...replaced.headers }
        }))
      })
    )
    const layer = Montferland.layerWith({}).pipe(
      Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
      Layer.provide(Retry.layer(options.policy ?? Retry.noRetries))
    )
    return { layer, seen: Ref.get(seen) }
  })
