import { Municipality } from "@kliko/core"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import * as Headers from "effect/http/Headers"
import * as HttpClientError from "effect/http/HttpClientError"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import * as Ref from "effect/Ref"
import { Burgerportaal, Registry, Retry, Testing } from "../src/index.ts"

export type Reply =
  | { readonly fake: true }
  | { readonly json: unknown; readonly status?: number; readonly headers?: Readonly<Record<string, string>> }
  | { readonly text: string; readonly status?: number; readonly headers?: Readonly<Record<string, string>> }
  | { readonly empty: number }
  | { readonly transportError: true }
  | { readonly hang: true }

export type Kind = "signUp" | "refresh" | "address" | "calendar" | "other"

export interface Seen {
  readonly kind: Kind
  readonly method: string
  readonly url: string
  readonly redirect: string
  readonly tracerDisabled: boolean
  readonly userAgent: string
  readonly authorization: string
  readonly apiKey: string
  /** Whether the key's header would be redacted if this request were logged. */
  readonly keyRedacted: boolean
}

const kindOf = (url: URL): Kind =>
  url.pathname.endsWith("accounts:signUp")
    ? "signUp"
    : url.pathname === "/v1/token"
    ? "refresh"
    : url.pathname.endsWith("/calendar")
    ? "calendar"
    : url.pathname.endsWith("/address")
    ? "address"
    : "other"

/**
 * An `HttpClient` over the fake that replies to the n-th request of a kind with
 * `replies[kind][n]` when given (the fake otherwise), and records what each
 * request looked like.
 */
export const scripted = (
  replies: Partial<Record<Kind, ReadonlyArray<Reply>>> = {},
  options: {
    readonly policy?: Retry.Policy
    readonly fake?: Testing.FakeBurgerportaal
    readonly apiKey?: string | null
    /** Wraps the scripted client before the SDK gets it (`refusal.ts`'s request count). */
    readonly client?: (client: HttpClient.HttpClient) => HttpClient.HttpClient
  } = {}
) =>
  Effect.gen(function*() {
    const seen = yield* Ref.make<ReadonlyArray<Seen>>([])
    const fake = options.fake ?? Testing.defaultBurgerportaal
    const client = HttpClient.make((request: HttpClientRequest.HttpClientRequest, url, _signal, fiber) =>
      Effect.gen(function*() {
        const init = Context.getOrUndefined(fiber.context, FetchHttpClient.RequestInit)
        const kind = kindOf(url)
        const all = yield* Ref.updateAndGet(seen, (list) => [...list, {
          kind,
          method: request.method,
          url: url.toString(),
          redirect: init?.redirect ?? "follow",
          tracerDisabled: fiber.getRef(HttpClient.TracerDisabledWhen)(request),
          userAgent: request.headers["user-agent"] ?? "",
          authorization: request.headers["authorization"] ?? "",
          apiKey: request.headers["x-goog-api-key"] ?? "",
          keyRedacted: typeof Headers.redact(request.headers, fiber.getRef(Headers.CurrentRedactedNames))["x-goog-api-key"] !== "string"
        }])
        const n = all.filter((s) => s.kind === kind).length
        const list = replies[kind] ?? []
        const reply: Reply = list[n - 1] ?? { fake: true }
        if ("transportError" in reply) {
          return yield* new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request, description: "connection reset" })
          })
        }
        if ("hang" in reply) return yield* Effect.never
        if ("fake" in reply) return yield* Testing.respond(fake)(request, url)
        if ("empty" in reply) return HttpClientResponse.fromWeb(request, new Response(null, { status: reply.empty }))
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
    const key = options.apiKey === undefined ? Testing.FAKE_API_KEY : options.apiKey
    const layer = Burgerportaal.layerWith({ apiKey: key === null ? Option.none() : Option.some(Redacted.make(key)) }).pipe(
      Layer.provide(Layer.succeed(HttpClient.HttpClient, options.client === undefined ? client : options.client(client))),
      Layer.provide(Retry.layer(options.policy ?? Retry.noRetries))
    )
    return { layer, seen: Ref.get(seen) }
  })

/** Utrecht's organisation, serving the test municipality `0344` with its codes mapped as the tests need. */
export const testEntry = (overrides: Partial<Registry.Entry> = {}): Registry.Entry => {
  const base = Registry.entries.find((e) => e.id === "gemeente-utrecht") ?? Registry.entries[0]
  return {
    ...base,
    served: [Municipality.make("0344", "Utrecht")],
    excluded: [],
    codes: { GFT: "GREEN", PAPIER: "PAPER", KERST: "TREE", KCA: "MOBILE_DROP_OFF" },
    ...overrides
  }
}
