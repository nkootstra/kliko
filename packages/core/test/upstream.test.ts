/** The shared upstream safeguards: a body cap that stops the download, a fixed host, no redirects followed. */
import { assert, describe, it } from "@effect/vitest"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import { TestClock } from "effect/testing"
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
    }))
})

/** 2026-10-21T07:28:00Z, a whole second. */
const T = Date.UTC(2026, 9, 21, 7, 28, 0)
const IMF = "Wed, 21 Oct 2026 07:28:00 GMT"

/** A 503 with this `Retry-After`, read the way every SDK reads it. */
const unavailable = (header: string | undefined) =>
  new Upstream.UpstreamHttpError({ operation: "x", status: 503, retryAfterSeconds: Upstream.retryAfterSeconds(header) })

describe("Retry-After", () => {
  it.effect("reads delay-seconds, trimmed; a sign, a fraction or junk is no Retry-After", () =>
    Effect.sync(() => {
      assert.strictEqual(Upstream.retryAfterSeconds("0"), 0)
      assert.strictEqual(Upstream.retryAfterSeconds("120"), 120)
      assert.strictEqual(Upstream.retryAfterSeconds(" 5 "), 5)
      assert.strictEqual(Upstream.retryAfterSeconds("007"), 7)
      assert.isNull(Upstream.retryAfterSeconds(undefined))
      assert.isNull(Upstream.retryAfterSeconds(""))
      assert.isNull(Upstream.retryAfterSeconds("   "))
      assert.isNull(Upstream.retryAfterSeconds("-5"))
      assert.isNull(Upstream.retryAfterSeconds("+5"))
      assert.isNull(Upstream.retryAfterSeconds("1.5"))
      assert.isNull(Upstream.retryAfterSeconds("1e3"))
      assert.isNull(Upstream.retryAfterSeconds("Infinity"))
      assert.isNull(Upstream.retryAfterSeconds("NaN"))
      assert.isNull(Upstream.retryAfterSeconds("soon"))
    }))

  it.effect("a huge delay stays finite and is never retried early", () =>
    Effect.sync(() => {
      const huge = [ "99999999999999999999999", "9".repeat(400) ]
      huge.forEach((header) => {
        const seconds = Upstream.retryAfterSeconds(header)
        assert.isTrue(seconds !== null && Number.isFinite(seconds) && seconds > 3)
        assert.isTrue(Upstream.isTransient(unavailable(header)))
        assert.isFalse(Upstream.isRetryable(unavailable(header)))
      })
    }))

  it.effect("reads an HTTP-date in all three forms against the Clock", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(T - 2_000)
      assert.strictEqual(Upstream.retryAfterSeconds(IMF), 2)
      assert.strictEqual(Upstream.retryAfterSeconds("Wednesday, 21-Oct-26 07:28:00 GMT"), 2)
      assert.strictEqual(Upstream.retryAfterSeconds("Wed Oct 21 07:28:00 2026"), 2)
      // asctime pads a one-digit day with a space
      const padded = Upstream.retryAfterSeconds("Mon Nov  2 07:28:00 2026")
      assert.isNotNull(padded)
      assert.strictEqual(padded, Upstream.retryAfterSeconds("Mon, 02 Nov 2026 07:28:00 GMT"))
      assert.strictEqual(Upstream.retryAfterSeconds(`  ${IMF}  `), 2)
      // the same header later: the clock is really read
      yield* TestClock.setTime(T - 1_000)
      assert.strictEqual(Upstream.retryAfterSeconds(IMF), 1)
    }))

  it.effect("rounds a date up to whole seconds, and a date now or past is 0", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(T - 2_500)
      assert.strictEqual(Upstream.retryAfterSeconds(IMF), 3)
      yield* TestClock.setTime(T - 1)
      assert.strictEqual(Upstream.retryAfterSeconds(IMF), 1)
      yield* TestClock.setTime(T)
      assert.strictEqual(Upstream.retryAfterSeconds(IMF), 0)
      yield* TestClock.setTime(T + 86_400_000)
      assert.strictEqual(Upstream.retryAfterSeconds(IMF), 0)
      assert.isTrue(Upstream.isRetryable(unavailable(IMF)))
    }))

  it.effect("reads an RFC 850 year more than 50 years ahead as last century", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(T)
      // 2076 is 50 years ahead: kept; 2077 would be 51, so 77 is 1977, long past
      assert.isTrue((Upstream.retryAfterSeconds("Wednesday, 21-Oct-76 07:28:00 GMT") ?? 0) > 3)
      assert.strictEqual(Upstream.retryAfterSeconds("Thursday, 21-Oct-77 07:28:00 GMT"), 0)
    }))

  it.effect("a malformed date is no Retry-After", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(T - 2_000)
      const malformed = [
        "Wed, 31 Feb 2026 07:28:00 GMT", // no such day
        "Wed, 21 Oct 2026 24:00:00 GMT", // no such hour
        "Wed, 21 Oct 2026 07:60:00 GMT",
        "Wed, 21 Oct 2026 07:28:00 UTC", // not GMT
        "Wed, 21 Oct 2026 07:28:00 +0000",
        "wed, 21 oct 2026 07:28:00 GMT", // names are case-sensitive
        "Wed, 21 Oct 26 07:28:00 GMT",
        "Wed, 1 Oct 2026 07:28:00 GMT",
        "2026-10-21T07:28:00Z",
        "Wed Oct 21 07:28:00 2026 GMT",
        "Wednesday, 21-Oct-2026 07:28:00 GMT",
        "Wed, 21 Oct 2026"
      ]
      malformed.forEach((header) => assert.isNull(Upstream.retryAfterSeconds(header), header))
      assert.isTrue(Upstream.isRetryable(unavailable(malformed[0])))
    }))

  it.effect("a date further away than the maximum is a transient failure, not retried", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(T - 60_000)
      assert.strictEqual(Upstream.retryAfterSeconds(IMF), 60)
      assert.isTrue(Upstream.isTransient(unavailable(IMF)))
      assert.isFalse(Upstream.isRetryable(unavailable(IMF)))
    }))

  it.effect.each([
    ["delay-seconds", "3"],
    ["an HTTP-date", IMF]
  ])("the retry waits at least as long as %s asks", ([, header]) =>
    Effect.gen(function*() {
      yield* TestClock.setTime(T - 2_500)
      const attempts = yield* Ref.make(0)
      const call = Ref.updateAndGet(attempts, (n) => n + 1).pipe(
        Effect.flatMap((n) => n === 1 ? Effect.fail(unavailable(header)) : Effect.succeed("ok"))
      )
      const fiber = yield* call.pipe(
        Effect.retry({ schedule: Upstream.defaultPolicy, while: Upstream.isRetryable }),
        Effect.forkChild
      )
      // the date is 2.5 s away and rounds up to 3 s; the backoff alone would retry within 300 ms
      yield* TestClock.adjust("2999 millis")
      assert.strictEqual(yield* Ref.get(attempts), 1)
      yield* TestClock.adjust("1 millis")
      assert.strictEqual(yield* Fiber.join(fiber), "ok")
      assert.strictEqual(yield* Ref.get(attempts), 2)
    }))

  it.effect("a Retry-After past the maximum fails at once with the transient error", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(T - 60_000)
      const attempts = yield* Ref.make(0)
      const error = yield* Ref.update(attempts, (n) => n + 1).pipe(
        Effect.flatMap(() => Effect.fail(unavailable(IMF))),
        Effect.retry({ schedule: Upstream.defaultPolicy, while: Upstream.isRetryable }),
        Effect.flip
      )
      assert.strictEqual(error.retryAfterSeconds, 60)
      assert.strictEqual(yield* Ref.get(attempts), 1)
    }))

  it.effect.prop("any delay-seconds value round-trips", [Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_000_000_000 }))], ([seconds]) =>
    Effect.sync(() => {
      assert.strictEqual(Upstream.retryAfterSeconds(String(seconds)), seconds)
    }))

  it.effect.prop(
    "an IMF-fixdate s seconds ahead asks for s seconds, and once past for 0",
    [
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4_000_000_000 })),
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 10_000_000 }))
    ],
    ([nowSeconds, ahead]) =>
      Effect.sync(() => {
        const now = DateTime.makeUnsafe(nowSeconds * 1000)
        const date = new Date((nowSeconds + ahead) * 1000).toUTCString()
        assert.strictEqual(Upstream.retryAfterSecondsAt(date, now), ahead)
        assert.strictEqual(Upstream.retryAfterSecondsAt(date, DateTime.makeUnsafe((nowSeconds + ahead) * 1000 + 1)), 0)
      })
  )
})
