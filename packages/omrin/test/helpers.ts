import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientError from "effect/http/HttpClientError"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import type { Options } from "../src/Config.ts"
import { Omrin, Retry, Testing } from "../src/index.ts"

/** What one request looked like. */
export interface Seen {
  readonly method: string
  readonly url: string
  readonly redirect: string
  readonly tracerDisabled: boolean
  readonly userAgent: string
  readonly cookie: string
}

/** A reply instead of the fake site's own: a response, a broken connection, or no answer at all. */
export type Override =
  | { readonly status: number; readonly body?: string; readonly headers?: Readonly<Record<string, string>> }
  | { readonly transportError: true }
  | { readonly hang: true }

/**
 * The fake Omrin site, with `override` replacing its answer to the requests it
 * picks (the n-th request is `n`, from 1), every request recorded, and each
 * answer held by `pause` first.
 */
export const site = (
  override: (request: HttpClientRequest.HttpClientRequest, url: URL, n: number) => Option.Option<Override> = () => Option.none(),
  homes: Testing.FakeOmrin = Testing.defaultHomes,
  policy: Retry.Policy = Retry.noRetries,
  options: Partial<Options> = {},
  /** Runs before each answer (the n-th request is `n`), to hold requests in flight: a `TestClock` sleep, say. */
  pause: (url: URL, n: number) => Effect.Effect<void> = () => Effect.void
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
          cookie: request.headers["cookie"] ?? ""
        }])
        yield* pause(url, all.length)
        const replaced = override(request, url, all.length)
        if (Option.isNone(replaced)) return yield* Testing.respond(homes)(request, url)
        const reply = replaced.value
        if ("transportError" in reply) {
          return yield* new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request, description: "connection reset" })
          })
        }
        if ("hang" in reply) return yield* Effect.never
        return HttpClientResponse.fromWeb(request, new Response(reply.body ?? null, {
          status: reply.status,
          headers: { "content-type": "text/html; charset=utf-8", ...reply.headers }
        }))
      })
    )
    const layer = Omrin.layerWith(options).pipe(
      Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
      Layer.provide(Retry.layer(policy))
    )
    return { layer, seen: Ref.get(seen) }
  })

/** Whether a request is the result page. */
export const isResult = (url: URL): boolean => url.searchParams.get("step") === "1"
/** Whether a request is the address lookup. */
export const isLookup = (url: URL): boolean => url.pathname.startsWith("/api/postcodeapi/")
