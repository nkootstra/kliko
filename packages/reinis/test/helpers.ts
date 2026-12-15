import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientError from "effect/http/HttpClientError"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as Match from "effect/Match"
import * as Ref from "effect/Ref"
import { Reinis, Retry, Testing } from "../src/index.ts"

export type Reply =
  | { readonly reinis: Testing.FakeReinis }
  | { readonly json: unknown; readonly status?: number; readonly headers?: Readonly<Record<string, string>> }
  | {
    readonly text: string
    readonly status?: number
    readonly headers?: Readonly<Record<string, string>>
    readonly cookies?: ReadonlyArray<string>
  }
  | { readonly transportError: true }
  | { readonly hang: true }

export interface Seen {
  readonly method: string
  readonly url: string
  readonly redirect: string
  readonly tracerDisabled: boolean
  readonly userAgent: string
  readonly nextAction: string
  readonly contentType: string
  readonly cookie: string
  readonly body: string
}

const bodyText = (request: HttpClientRequest.HttpClientRequest): string =>
  Match.value(request.body).pipe(
    Match.tag("Uint8Array", (body) => new TextDecoder().decode(body.body)),
    Match.orElse(() => "")
  )

/** The form's answer in React's flight rows, as the live site writes it. */
export const flight = (result: unknown, pointer = "$@1", row = "1") =>
  `2:"$Sreact.fragment"\n0:{"a":"${pointer}","q":"","i":false}\n${row}:${JSON.stringify(result)}\n`

/** The cookie with the address Reinis chose. */
export const echoCookie = (echo: unknown) => `scoop_address=${encodeURIComponent(JSON.stringify(echo))}; Path=/; Secure; SameSite=lax`

export const testEcho = { postcode: "0000ZZ", huisnummer: "1", straat: "Teststraat", plaats: "Testdorp", gemeente: "Voorne aan Zee" }

export const UUID = "00000000-0000-4000-8000-000000000001"

/** A found address: the action's answer, with the session and chosen-address cookies. */
export const chosen = (echo: unknown = testEcho): Reply => ({
  text: flight({ ok: true, data: { addressId: UUID } }),
  headers: { "content-type": "text/x-component" },
  cookies: [`scoop_at=session-1; Path=/; HttpOnly`, echoCookie(echo)]
})

/** A refusal with one of Reinis's codes. */
export const refused = (error: string): Reply => ({
  text: flight({ ok: false, error }),
  headers: { "content-type": "text/x-component" }
})

/** A day's pickups as the calendar route lists them, with the fields Kliko never reads. */
export const day = (date: string, ...streams: ReadonlyArray<string>) => ({
  date,
  pickups: streams.map((streamId, i) => ({
    id: `test-${date}-${i}`,
    date,
    streamId,
    route: "Test",
    wijk: "Test",
    postcode: "0000ZZ",
    plaats: "Testdorp",
    addressIds: [UUID],
    window: null
  }))
})

/** The calendar route's answer: these days, and Reinis's flags when given. */
export const calendarReply = (days: ReadonlyArray<unknown>, flags: Readonly<Record<string, unknown>> = {}): Reply => ({
  json: { ok: true, data: { days, ...flags } }
})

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
          method: request.method,
          url: url.toString(),
          redirect: init?.redirect ?? "follow",
          tracerDisabled: fiber.getRef(HttpClient.TracerDisabledWhen)(request),
          userAgent: request.headers["user-agent"] ?? "",
          nextAction: request.headers["next-action"] ?? "",
          contentType: Match.value(request.body).pipe(
            Match.tag("Uint8Array", (body) => body.contentType),
            Match.orElse(() => "")
          ),
          cookie: request.headers["cookie"] ?? "",
          body: bodyText(request)
        }])
        const reply = replies[Math.min(all.length, replies.length) - 1] ?? { text: "" }
        if ("transportError" in reply) {
          return yield* new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request, description: "connection reset" })
          })
        }
        if ("hang" in reply) return yield* Effect.never
        if ("reinis" in reply) return yield* Testing.respond(reply.reinis)(request, url)
        if ("json" in reply) {
          return HttpClientResponse.fromWeb(request, new Response(JSON.stringify(reply.json), {
            status: reply.status ?? 200,
            headers: { "content-type": "application/json; charset=utf-8", ...reply.headers }
          }))
        }
        const headers = new Headers({ "content-type": "text/html", ...reply.headers })
        for (const cookie of reply.cookies ?? []) headers.append("set-cookie", cookie)
        return HttpClientResponse.fromWeb(request, new Response(reply.text, { status: reply.status ?? 200, headers }))
      })
    )
    const layer = Reinis.layerWith({}).pipe(
      Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
      Layer.provide(Retry.layer(policy))
    )
    return { layer, seen: Ref.get(seen) }
  })
