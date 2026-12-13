/** The shared upstream safeguards: a body cap that stops the download, a fixed host, no redirects followed. */
import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Ref from "effect/Ref"
import { Upstream } from "../src/index.ts"

/** A client that answers every request with `body`, recording URLs and the redirect mode. */
const answering = (body: string, seen: Ref.Ref<ReadonlyArray<string>>) =>
  HttpClient.make((request) =>
    Effect.gen(function*() {
      const init = yield* Effect.serviceOption(FetchHttpClient.RequestInit)
      const redirect = init._tag === "Some" ? init.value.redirect ?? "follow" : "follow"
      yield* Ref.update(seen, (all) => [...all, `${request.url} ${redirect}`])
      return HttpClientResponse.fromWeb(request, new Response(body, { headers: { "content-type": "application/json" } }))
    }))

describe("Upstream", () => {
  it.effect("reads a body within the cap, and refuses one past it", () =>
    Effect.gen(function*() {
      const seen = yield* Ref.make<ReadonlyArray<string>>([])
      const client = Upstream.guard(answering(JSON.stringify({ ok: "x".repeat(100) }), seen), {
        host: "https://upstream.test",
        headers: { "User-Agent": "test" }
      })
      const response = yield* client.get("/calendar")
      const json = yield* Upstream.readJson("calendar", response, 1_000)
      assert.deepStrictEqual(json, { ok: "x".repeat(100) })
      const big = yield* client.get("/calendar")
      const error = yield* Effect.flip(Upstream.readText("calendar", big, 50))
      assert.strictEqual(error._tag, "UpstreamDecodeError")
      assert.isFalse(Upstream.isTransient(error))
      assert.deepStrictEqual(yield* Ref.get(seen), [
        "https://upstream.test/calendar manual",
        "https://upstream.test/calendar manual"
      ])
    }))

  it.effect("retries only transient failures, and not past a long Retry-After", () =>
    Effect.sync(() => {
      const http = (status: number, retryAfterSeconds: number | null = null) =>
        new Upstream.UpstreamHttpError({ operation: "x", status, retryAfterSeconds })
      assert.isTrue(Upstream.isRetryable(http(503)))
      assert.isTrue(Upstream.isRetryable(http(429, 2)))
      assert.isFalse(Upstream.isRetryable(http(429, 60)))
      assert.isFalse(Upstream.isRetryable(http(404)))
      assert.isFalse(Upstream.isRetryable(new Upstream.UpstreamDecodeError({ operation: "x", issue: "y" })))
      assert.strictEqual(Upstream.retryAfterSeconds(" 5 "), 5)
      assert.isNull(Upstream.retryAfterSeconds("Wed, 21 Oct 2026 07:28:00 GMT"))
    }))
})
