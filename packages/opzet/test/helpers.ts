import type { Collector } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientError from "effect/http/HttpClientError"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import type * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as Ref from "effect/Ref"
import { collectorsFor, Deployment, Opzet, Testing } from "../src/index.ts"

export type Reply =
  | { readonly json: unknown; readonly status?: number }
  | { readonly text: string; readonly status?: number; readonly headers?: Readonly<Record<string, string>> }
  | { readonly transportError: true }
  | { readonly hang: true }

/**
 * An `HttpClient` that replies with `replies[n]` to the n-th request (the last
 * one repeats) and records each requested URL.
 */
export const scripted = (replies: ReadonlyArray<Reply>) =>
  Effect.gen(function*() {
    const urls = yield* Ref.make<ReadonlyArray<string>>([])
    const redirects = yield* Ref.make<ReadonlyArray<string>>([])
    const traced = yield* Ref.make<ReadonlyArray<boolean>>([])
    const client = HttpClient.make((request: HttpClientRequest.HttpClientRequest, url, _signal, fiber) =>
      Effect.gen(function*() {
        // The redirect mode a fetch-based client would use for this request.
        const init = Context.getOrUndefined(fiber.context, FetchHttpClient.RequestInit)
        yield* Ref.update(redirects, (all) => [...all, init?.redirect ?? "follow"])
        yield* Ref.update(traced, (all) => [...all, !fiber.getRef(HttpClient.TracerDisabledWhen)(request)])
        const seen = yield* Ref.updateAndGet(urls, (all) => [...all, url.toString()])
        const reply = replies[Math.min(seen.length, replies.length) - 1] ?? { json: [] }
        if ("transportError" in reply) {
          return yield* new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request, description: "connection reset" })
          })
        }
        if ("hang" in reply) return yield* Effect.never
        const response: HttpClientResponse.HttpClientResponse = "json" in reply
          ? Testing.jsonResponse(request, reply.status ?? 200, reply.json)
          : Testing.textResponse(request, reply.status ?? 200, reply.text, reply.headers)
        return response
      })
    )
    const layer = Opzet.layerWith({}).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, client)))
    return { layer, urls: Ref.get(urls), redirects: Ref.get(redirects), traced: Ref.get(traced) }
  })

const byId = (id: string): Deployment.Deployment => {
  const found = Deployment.deployments.find((d) => d.id === id)
  if (found === undefined) throw new Error(`no deployment ${id}`)
  return found
}

export const hvc = byId("hvc")
export const dar = byId("dar")
export const voorschoten = byId("voorschoten")

/** The first served municipality of a deployment (every one used here serves some). */
export const firstServed = (deployment: Deployment.Deployment) => {
  const [first] = deployment.served
  if (first === undefined) throw new Error(`${deployment.id} serves nothing`)
  return first
}

/** HVC's SDK operations. */
export const hvcApi = Effect.map(Effect.service(Opzet), (sdk) => sdk.forDeployment(hvc))

/** HVC as a `WasteCollector`. */
export const hvcCollector: Effect.Effect<Collector.WasteCollector, never, Opzet> = Effect.map(
  collectorsFor([hvc]),
  Arr.headNonEmpty
)
