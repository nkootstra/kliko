/**
 * `Upstream.send`, the request pipeline every SDK shares: transport failures
 * typed, a timeout per attempt, transient failures retried by the SDK's
 * policy; and the shared pieces around it (`makePolicy`, `toUnavailable`,
 * `clientConfig`, `makeRetry`).
 */
import { assert, describe, it } from "@effect/vitest"
import * as Arr from "effect/Array"
import * as Cause from "effect/Cause"
import * as Clock from "effect/Clock"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as HttpClientError from "effect/http/HttpClientError"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as Schedule from "effect/Schedule"
import * as Schema from "effect/Schema"
import { TestClock } from "effect/testing"
import { FailureReason, transientOf, Upstream } from "../src/index.ts"

const request = HttpClientRequest.get("https://upstream.test/calendar")

type Reply = { readonly status: number; readonly retryAfter?: string } | "network" | "hang"

/** A request that answers each attempt with the next reply (the last one repeats), counting attempts. */
const scripted = (replies: ReadonlyArray<Reply>, attempts: Ref.Ref<number>) =>
  Ref.getAndUpdate(attempts, (n) => n + 1).pipe(
    Effect.flatMap((n) => {
      const reply = replies[Math.min(n, replies.length - 1)] ?? "hang"
      if (reply === "hang") return Effect.never
      if (reply === "network") {
        return Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request, description: "connection reset" })
          })
        )
      }
      return Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response("ok", {
            status: reply.status,
            headers: reply.retryAfter === undefined ? {} : { "retry-after": reply.retryAfter }
          })
        )
      )
    })
  )

/** An SDK's `read`: 200 is the body, anything else the shared HTTP error. */
const read = (response: HttpClientResponse.HttpClientResponse): Effect.Effect<string, Upstream.UpstreamError> =>
  response.status === 200
    ? Upstream.readText("calendar", response)
    : Effect.flatMap(Upstream.httpError("calendar", response), Effect.fail)

const options = {
  operation: "calendar",
  timeout: Duration.seconds(10),
  policy: Upstream.defaultPolicy,
  retryable: Upstream.isRetryable,
  log: "test request failed",
  span: "Test.http.calendar"
}

/** Runs `send` over the replies, with time moved far enough for every retry and timeout. */
const run = (replies: ReadonlyArray<Reply>, policy: Upstream.Policy = Upstream.defaultPolicy) =>
  Effect.gen(function*() {
    const attempts = yield* Ref.make(0)
    const fiber = yield* Upstream.send(scripted(replies, attempts), read, { ...options, policy }).pipe(
      Effect.result,
      Effect.forkChild
    )
    yield* TestClock.adjust("2 minutes")
    const result = yield* Fiber.join(fiber)
    return { result, attempts: yield* Ref.get(attempts) }
  })

describe("Upstream.send", () => {
  it.effect("answers with what read makes of the response, in one attempt", () =>
    Effect.gen(function*() {
      const { result, attempts } = yield* run([{ status: 200 }])
      assert.strictEqual(result._tag, "Success")
      if (result._tag === "Success") assert.strictEqual(result.success, "ok")
      assert.strictEqual(attempts, 1)
    }))

  it.effect("a transport failure is a network TransportError, retried three times", () =>
    Effect.gen(function*() {
      const { result, attempts } = yield* run(["network"])
      assert.strictEqual(result._tag, "Failure")
      if (result._tag === "Failure") {
        assert.deepStrictEqual(
          result.failure,
          new Upstream.TransportError({ operation: "calendar", reason: "network", detail: "TransportError" })
        )
      }
      assert.strictEqual(attempts, 4)
    }))

  it.effect("an attempt past the timeout is a timeout TransportError naming it", () =>
    Effect.gen(function*() {
      const { result, attempts } = yield* run(["hang"], Upstream.noRetries)
      assert.strictEqual(result._tag, "Failure")
      if (result._tag === "Failure") {
        assert.deepStrictEqual(
          result.failure,
          new Upstream.TransportError({
            operation: "calendar",
            reason: "timeout",
            detail: `no response within ${Duration.seconds(10).toString()}`
          })
        )
      }
      assert.strictEqual(attempts, 1)
    }))

  it.effect("an attempt that timed out is retried with its own timeout, and a later answer wins", () =>
    Effect.gen(function*() {
      const { result, attempts } = yield* run(["hang", { status: 200 }])
      assert.strictEqual(result._tag, "Success")
      assert.strictEqual(attempts, 2)
    }))

  it.effect("a host that hangs is asked twice, not four times, and the failure stays a transient timeout", () =>
    Effect.gen(function*() {
      const attempts = yield* Ref.make(0)
      const fiber = yield* Upstream.send(scripted(["hang", "hang", { status: 200 }], attempts), read, options).pipe(
        Effect.result,
        Effect.forkChild
      )
      // Two timeouts and the first backoff (250 ms, jittered to at most 300 ms): done by 20.3 s, never 41 s.
      yield* TestClock.adjust("20300 millis")
      const result = yield* Fiber.join(fiber)
      assert.strictEqual(yield* Ref.get(attempts), 2)
      assert.strictEqual(result._tag, "Failure")
      if (result._tag === "Failure") {
        assert.strictEqual(result.failure._tag, "TransportError")
        // Still a transient CollectorUnavailable for the cache, which serves a stale entry only for those.
        const unavailable = Upstream.toUnavailable("Test", result.failure)
        assert.isTrue(unavailable.transient)
      }
    }))

  it.effect("fast transient failures are still retried three times, and a timeout after them ends the retries", () =>
    Effect.gen(function*() {
      const fast = yield* run([{ status: 503 }, { status: 503 }, { status: 503 }, { status: 200 }])
      assert.strictEqual(fast.result._tag, "Success")
      assert.strictEqual(fast.attempts, 4)
      const then = yield* run(["network", "hang", { status: 200 }])
      assert.strictEqual(then.result._tag, "Failure", "the hang started inside the budget, the retry after it would not")
      assert.strictEqual(then.attempts, 2)
    }))

  it.effect("a transient status is retried until it answers", () =>
    Effect.gen(function*() {
      const { result, attempts } = yield* run([{ status: 503 }, { status: 502 }, { status: 200 }])
      assert.strictEqual(result._tag, "Success")
      assert.strictEqual(attempts, 3)
    }))

  it.effect("an answer that is not transient is never retried", () =>
    Effect.gen(function*() {
      const { result, attempts } = yield* run([{ status: 404 }])
      assert.strictEqual(result._tag, "Failure")
      if (result._tag === "Failure") assert.strictEqual(result.failure._tag, "UpstreamHttpError")
      assert.strictEqual(attempts, 1)
    }))

  it.effect("a Retry-After past the maximum is not waited for", () =>
    Effect.gen(function*() {
      const { result, attempts } = yield* run([{ status: 429, retryAfter: "60" }, { status: 200 }])
      assert.strictEqual(result._tag, "Failure")
      assert.strictEqual(attempts, 1)
    }))

  it.effect("a Retry-After within the maximum is waited for, then retried", () =>
    Effect.gen(function*() {
      const attempts = yield* Ref.make(0)
      const fiber = yield* Upstream.send(scripted([{ status: 429, retryAfter: "3" }, { status: 200 }], attempts), read, options)
        .pipe(Effect.forkChild)
      yield* TestClock.adjust("2999 millis")
      assert.strictEqual(yield* Ref.get(attempts), 1)
      yield* TestClock.adjust("1 millis")
      assert.strictEqual(yield* Fiber.join(fiber), "ok")
      assert.strictEqual(yield* Ref.get(attempts), 2)
    }))

  it.effect("the SDK's own retryable decides, and its own failures from request pass through", () =>
    Effect.gen(function*() {
      class Refused extends Schema.TaggedError<Refused>()("Refused", {}) {}
      const attempts = yield* Ref.make(0)
      const error = yield* Upstream.send(
        Ref.update(attempts, (n) => n + 1).pipe(Effect.flatMap(() => Effect.fail(new Refused()))),
        (_: HttpClientResponse.HttpClientResponse) => Effect.fail(new Refused()),
        { ...options, policy: Upstream.noRetries, retryable: () => true }
      ).pipe(Effect.flip)
      assert.strictEqual(error._tag, "Refused")
      // no retries under noRetries even though retryable says yes
      assert.strictEqual(yield* Ref.get(attempts), 1)
      const retried = yield* Ref.make(0)
      yield* Upstream.send(
        Ref.update(retried, (n) => n + 1).pipe(Effect.flatMap(() => Effect.fail(new Refused()))),
        (_: HttpClientResponse.HttpClientResponse) => Effect.fail(new Refused()),
        { ...options, policy: Upstream.makePolicy(() => Option.none()), retryable: () => false }
      ).pipe(Effect.flip)
      assert.strictEqual(yield* Ref.get(retried), 1)
    }))
})

describe("Upstream.budgeted", () => {
  it.effect("the budget counts from the first failure: a timeout, then fast failures, still gets every retry", () =>
    Effect.gen(function*() {
      const { result, attempts } = yield* run(["hang", { status: 503 }, { status: 503 }, { status: 200 }])
      assert.strictEqual(result._tag, "Success")
      assert.strictEqual(attempts, 4)
    }))

  it.effect("with no backoff at all, a host that hangs is still asked twice", () =>
    Effect.gen(function*() {
      const attempts = yield* Ref.make(0)
      const fiber = yield* Upstream.send(scripted(["hang"], attempts), read, { ...options, policy: Schedule.recurs(3) }).pipe(
        Effect.result,
        Effect.forkChild
      )
      yield* TestClock.adjust("2 minutes")
      assert.strictEqual((yield* Fiber.join(fiber))._tag, "Failure")
      assert.strictEqual(yield* Ref.get(attempts), 2, "the second timeout comes exactly one timeout after the first: no third")
    }))

  it.effect("never sleeps past the budget: a Retry-After longer than the timeout fails at once", () =>
    Effect.gen(function*() {
      const attempts = yield* Ref.make(0)
      const fiber = yield* Upstream.send(
        scripted([{ status: 429, retryAfter: "3" }, { status: 200 }], attempts),
        read,
        { ...options, timeout: Duration.seconds(2) }
      ).pipe(Effect.result, Effect.forkChild)
      // No time passes: the 3 s wait would end past the 2 s budget, so it is never started.
      yield* TestClock.adjust("0 millis")
      const result = fiber.pollUnsafe()
      assert.isDefined(result, "failed without waiting")
      assert.isTrue(result !== undefined && Exit.isSuccess(result))
      if (result !== undefined && Exit.isSuccess(result)) {
        const outcome = result.value
        assert.strictEqual(outcome._tag, "Failure")
        if (outcome._tag === "Failure") {
          assert.instanceOf(outcome.failure, Upstream.UpstreamHttpError)
          if (outcome.failure instanceof Upstream.UpstreamHttpError) assert.strictEqual(outcome.failure.status, 429)
          assert.isTrue(Upstream.toUnavailable("Test", outcome.failure).transient)
        }
      }
      assert.strictEqual(yield* Ref.get(attempts), 1)
    }))

  it.effect("Retry-After waits that fit the budget are all taken: three waits of 3 s under 10 s", () =>
    Effect.gen(function*() {
      const { result, attempts } = yield* run([
        { status: 503, retryAfter: "3" },
        { status: 503, retryAfter: "3" },
        { status: 503, retryAfter: "3" },
        { status: 200 }
      ])
      assert.strictEqual(result._tag, "Success")
      assert.strictEqual(attempts, 4)
    }))

  it.effect("a wait that would cross the budget is not taken, though the one before it was", () =>
    Effect.gen(function*() {
      // 5 s timeout: the first 3 s wait ends at 3 s, the second would end at 6 s.
      const attempts = yield* Ref.make(0)
      const fiber = yield* Upstream.send(scripted([{ status: 503, retryAfter: "3" }], attempts), read, {
        ...options,
        timeout: Duration.seconds(5)
      }).pipe(Effect.result, Effect.forkChild)
      yield* TestClock.adjust("3 seconds")
      assert.isDefined(fiber.pollUnsafe(), "done at 3 s, not slept on to 6 s")
      assert.strictEqual(yield* Ref.get(attempts), 2)
    }))

  const between = (minimum: number, maximum: number) => Schema.Int.check(Schema.isBetween({ minimum, maximum }))

  it.effect.prop(
    "for any fixed backoff (none included) and timeout: a hanging host is asked at most twice, a fast-failing one while the retry starts within the timeout",
    {
      retries: between(0, 5),
      // No backoff at all is the edge where a retry would start exactly one timeout after the first failure.
      backoffMs: Schema.Union([Schema.Literal(0), between(1, 3000)]),
      timeoutS: between(1, 10)
    },
    ({ backoffMs, retries, timeoutS }) =>
      Effect.gen(function*() {
        const timeout = timeoutS * 1000
        const policy = Schedule.spaced(Duration.millis(backoffMs)).pipe(Schedule.upTo({ times: retries }))
        const sendOver = (reply: Reply) =>
          Effect.gen(function*() {
            const attempts = yield* Ref.make(0)
            const fiber = yield* Upstream.send(scripted([reply], attempts), read, {
              ...options,
              timeout: Duration.millis(timeout),
              policy
            }).pipe(Effect.result, Effect.forkChild)
            return { attempts, fiber }
          })

        // A host that always hangs: a retry only when its backoff fits the timeout, and never a third ask.
        const hangs = yield* sendOver("hang")
        const retriedOnce = retries >= 1 && backoffMs < timeout
        const failedBy = retriedOnce ? 2 * timeout + backoffMs : timeout
        yield* TestClock.adjust(Duration.millis(failedBy - 1))
        assert.isUndefined(hangs.fiber.pollUnsafe(), "still waiting on its last attempt")
        yield* TestClock.adjust(Duration.millis(1))
        const hung = hangs.fiber.pollUnsafe()
        assert.isTrue(hung !== undefined && Exit.isSuccess(hung) && hung.value._tag === "Failure", "failed by its last timeout")
        assert.strictEqual(yield* Ref.get(hangs.attempts), retriedOnce ? 2 : 1)
        yield* TestClock.adjust("2 minutes")
        assert.strictEqual(yield* Ref.get(hangs.attempts), retriedOnce ? 2 : 1, "and never again")

        // A host that fails at once: retry k starts k backoffs after the first failure, so it runs while k·d < T.
        const fails = yield* sendOver({ status: 503 })
        const expected = 1 + Arr.filter(Arr.range(1, retries), (k) => k <= retries && k * backoffMs < timeout).length
        yield* TestClock.adjust("2 minutes")
        assert.strictEqual((yield* Fiber.join(fails.fiber))._tag, "Failure")
        assert.strictEqual(yield* Ref.get(fails.attempts), expected)
      })
  )

  it.effect.prop(
    "for any Retry-After waits and timeout, every retry starts before the timeout has passed since the first failure",
    {
      timeoutS: between(1, 10),
      waits: Schema.Array(between(0, 3)).check(Schema.isMaxLength(4))
    },
    ({ timeoutS, waits }) =>
      Effect.gen(function*() {
        const starts = yield* Ref.make<ReadonlyArray<number>>([])
        const attempts = yield* Ref.make(0)
        const replies: ReadonlyArray<Reply> = [...Arr.map(waits, (wait) => ({ status: 503, retryAfter: String(wait) })), { status: 200 }]
        // Every attempt is answered at once, so the first failure is at 0 and each start is its distance from it.
        const request = Effect.andThen(
          Effect.flatMap(Clock.currentTimeMillis, (now) => Ref.update(starts, Arr.append(now))),
          scripted(replies, attempts)
        )
        const begin = yield* Clock.currentTimeMillis
        const fiber = yield* Upstream.send(request, read, { ...options, timeout: Duration.seconds(timeoutS) }).pipe(
          Effect.result,
          Effect.forkChild
        )
        yield* TestClock.adjust("2 minutes")
        yield* Fiber.join(fiber)
        const offsets = Arr.map(yield* Ref.get(starts), (start) => start - begin)
        assert.isTrue(offsets.length >= 1)
        for (const offset of offsets) assert.isBelow(offset, timeoutS * 1000, `an attempt started ${offset} ms after the first failure`)
      })
  )
})

describe("Upstream.makePolicy", () => {
  it.effect("waits as long as the SDK's own reading of its failure asks", () =>
    Effect.gen(function*() {
      class Busy extends Schema.TaggedError<Busy>()("Busy", { seconds: Schema.Number }) {}
      const policy = Upstream.makePolicy((error: Busy) => Option.some(Duration.seconds(error.seconds)))
      const attempts = yield* Ref.make(0)
      const fiber = yield* Ref.getAndUpdate(attempts, (n) => n + 1).pipe(
        Effect.flatMap((n) => n === 0 ? Effect.fail(new Busy({ seconds: 2 })) : Effect.succeed("ok")),
        Effect.retry(policy),
        Effect.forkChild
      )
      yield* TestClock.adjust("1999 millis")
      assert.strictEqual(yield* Ref.get(attempts), 1)
      yield* TestClock.adjust("1 millis")
      assert.strictEqual(yield* Fiber.join(fiber), "ok")
    }))
})

describe("Upstream.toUnavailable", () => {
  it.effect("names the operation and the failure, transient as isTransient says", () =>
    Effect.sync(() => {
      const network = Upstream.toUnavailable("Test", new Upstream.TransportError({ operation: "x", reason: "timeout", detail: "d" }))
      assert.deepStrictEqual([network.collector, network.transient, network.detail], ["Test", true, "x: timeout"])
      const http = Upstream.toUnavailable("Test", new Upstream.UpstreamHttpError({ operation: "x", status: 404, retryAfterSeconds: null }))
      assert.deepStrictEqual([http.transient, http.detail], [false, "x: HTTP 404"])
      const decode = new Upstream.UpstreamDecodeError({ operation: "x", issue: "secret" })
      assert.strictEqual(Upstream.toUnavailable("Test", decode).detail, "x: unreadable response")
      assert.strictEqual(Upstream.toUnavailable("Test", decode, "unreadable page").detail, "x: unreadable page")
    }))

  it.effect("keeps a decode failure's issue apart from the detail, for the live check; no other failure has one", () =>
    Effect.sync(() => {
      const decode = Upstream.toUnavailable("Test", new Upstream.UpstreamDecodeError({ operation: "x", issue: "the page lists no year" }))
      assert.deepStrictEqual([decode.detail, decode.issue], ["x: unreadable response", "the page lists no year"])
      assert.notInclude(decode.message, "lists no year")
      const gone = Upstream.toUnavailable("Test", new Upstream.UpstreamDecodeError({ operation: "x", issue: "gone", reason: "addressGone" }))
      assert.deepStrictEqual([gone.reason, gone.issue], ["addressGone", "gone"])
      const network = Upstream.toUnavailable("Test", new Upstream.TransportError({ operation: "x", reason: "timeout", detail: "d" }))
      const http = Upstream.toUnavailable("Test", new Upstream.UpstreamHttpError({ operation: "x", status: 503, retryAfterSeconds: null }))
      assert.isFalse("issue" in network)
      assert.isFalse("issue" in http)
    }))

  it.effect("carries what kind of failure it was, so no consumer reads it from the detail", () =>
    Effect.sync(() => {
      const reason = (error: Upstream.UpstreamError) => Upstream.toUnavailable("Test", error).reason
      const http = (status: number) => new Upstream.UpstreamHttpError({ operation: "x", status, retryAfterSeconds: null })
      assert.deepStrictEqual(
        [
          reason(new Upstream.TransportError({ operation: "x", reason: "timeout", detail: "d" })),
          reason(new Upstream.TransportError({ operation: "x", reason: "network", detail: "d" })),
          reason(http(429)),
          reason(http(503)),
          reason(http(408)),
          reason(http(404)),
          reason(http(302)),
          reason(http(204)),
          reason(new Upstream.UpstreamDecodeError({ operation: "x", issue: "d" }))
        ],
        ["timeout", "network", "rateLimited", "upstreamError", "upstreamError", "refused", "refused", "unreadable", "unreadable"]
      )
    }))

  // The cache serves stale data only for a transient failure, and the MCP answer says "ask again" only then: a
  // reason must never say "outage" for a failure that is not transient, or the other way round.
  it.effect("every shared failure is transient exactly as its reason says, for every HTTP status and every other kind", () =>
    Effect.sync(() => {
      const errors: ReadonlyArray<Upstream.UpstreamError> = [
        ...Arr.map(Arr.range(100, 599), (status) => new Upstream.UpstreamHttpError({ operation: "x", status, retryAfterSeconds: null })),
        new Upstream.TransportError({ operation: "x", reason: "timeout", detail: "d" }),
        new Upstream.TransportError({ operation: "x", reason: "network", detail: "d" }),
        new Upstream.UpstreamDecodeError({ operation: "x", issue: "d" }),
        new Upstream.UpstreamDecodeError({ operation: "x", issue: "d", reason: "addressGone" }),
        new Upstream.UpstreamDecodeError({ operation: "x", issue: "d", reason: "outOfArea" })
      ]
      const disagree = Arr.filter(Arr.map(errors, (error) => Upstream.toUnavailable("Test", error)), (unavailable) =>
        !Option.contains(transientOf(unavailable.reason), unavailable.transient))
      assert.deepStrictEqual(Arr.map(disagree, (u) => u.detail), [])
    }))

  it.effect("the documented kinds: an outage, a rate limit or a late shared lookup always transient, the rest never, noDays the SDK's", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(
        Arr.map(FailureReason.literals, (reason) => [reason, Option.getOrUndefined(transientOf(reason))]),
        [
          ["timeout", true],
          ["network", true],
          ["rateLimited", true],
          ["upstreamError", true],
          ["refused", false],
          ["unreadable", false],
          ["noDays", undefined],
          ["notPublished", false],
          ["tooManyAddresses", false],
          ["switchedOff", false],
          ["outOfArea", false],
          ["waitedTooLong", true],
          ["addressGone", false],
          ["unitUnclear", false]
        ]
      )
    }))
})

describe("Upstream.clientConfig and makeRetry", () => {
  const defaults = { userAgent: "kliko-test/0", requestTimeout: Duration.seconds(10) }

  it.effect("reads <PREFIX>_USER_AGENT and <PREFIX>_REQUEST_TIMEOUT, else the defaults", () =>
    Effect.gen(function*() {
      const read = (env: Record<string, string>) =>
        Effect.gen(function*() {
          return yield* Upstream.clientConfig("TEST", defaults)
        }).pipe(
          Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown(env))
        )
      assert.deepStrictEqual(yield* read({}), defaults)
      const set = yield* read({ TEST_USER_AGENT: "other", TEST_REQUEST_TIMEOUT: "3 seconds" })
      assert.strictEqual(set.userAgent, "other")
      assert.isTrue(Duration.equals(set.requestTimeout, Duration.seconds(3)))
      assert.strictEqual((yield* Effect.flip(read({ TEST_REQUEST_TIMEOUT: "soon" })))._tag, "ConfigError")
    }))

  const readTimeout = (timeout: string) =>
    Effect.exit(Upstream.clientConfig("TEST", defaults).parse(ConfigProvider.fromUnknown({ TEST_REQUEST_TIMEOUT: timeout })))

  it.effect.each(["0 millis", "-5 seconds", "1 nanos", "1 millis", "999 millis", "60001 millis", "2 minutes", "1000000 weeks", "Infinity"])(
    "refuses a request timeout of %s when the config is read, naming the variable",
    (timeout) =>
      Effect.gen(function*() {
        const exit = yield* readTimeout(timeout)
        assert.isTrue(Exit.isFailure(exit))
        if (Exit.isFailure(exit)) assert.include(String(Cause.squash(exit.cause)), "TEST_REQUEST_TIMEOUT")
      })
  )

  // Both bounds are included.
  it.effect.each([["1 second", Duration.seconds(1)], ["60 seconds", Duration.seconds(60)]] as const)(
    "accepts a request timeout of %s",
    ([timeout, expected]) =>
      Effect.gen(function*() {
        const exit = yield* readTimeout(timeout)
        assert.isTrue(Exit.isSuccess(exit) && Duration.equals(exit.value.requestTimeout, expected))
      })
  )

  it.effect.prop(
    "for any duration text, a request timeout is accepted exactly from 1 to 60 seconds, and read as written",
    {
      // Any amount, and by construction every bound in every unit: 1 s and 60 s, a step either side of each.
      amount: Schema.Union([
        Schema.Int.check(Schema.isBetween({ minimum: -200_000, maximum: 2_000_000 })),
        Schema.Literals([
          0, -1, 1, 59, 60, 61, 999, 1000, 1001, 59_999, 60_000, 60_001,
          999_999_999, 1_000_000_000, 1_000_000_001, 59_999_999_999, 60_000_000_000, 60_000_000_001
        ])
      ]),
      unit: Schema.Literals(["nanos", "millis", "seconds", "minutes", "Infinity", "-Infinity"])
    },
    ({ amount, unit }) =>
      Effect.gen(function*() {
        const text = unit === "Infinity" || unit === "-Infinity" ? unit : `${amount} ${unit}`
        // The bound in whole nanoseconds, by plain integer arithmetic.
        const perUnit = { nanos: 1n, millis: 1_000_000n, seconds: 1_000_000_000n, minutes: 60_000_000_000n }
        const nanos = unit === "Infinity" || unit === "-Infinity" ? undefined : BigInt(amount) * perUnit[unit]
        const accepted = nanos !== undefined && nanos >= 1_000_000_000n && nanos <= 60_000_000_000n
        const exit = yield* readTimeout(text)
        if (accepted) {
          assert.isTrue(Exit.isSuccess(exit) && Duration.equals(exit.value.requestTimeout, Duration.nanos(nanos)), `accepts ${text}`)
        } else {
          assert.isTrue(Exit.isFailure(exit), `refuses ${text}`)
          if (Exit.isFailure(exit)) assert.include(String(Cause.squash(exit.cause)), "TEST_REQUEST_TIMEOUT")
        }
      })
  )

  it.effect("the retry reference defaults to its policy, and its layer replaces it", () =>
    Effect.gen(function*() {
      const { layer, Retry } = Upstream.makeRetry("@kliko/test/Retry", Upstream.defaultPolicy)
      assert.strictEqual(yield* Retry, Upstream.defaultPolicy)
      const replaced = yield* Effect.provide(Effect.service(Retry), layer(Upstream.noRetries) satisfies Layer.Layer<never>)
      assert.strictEqual(replaced, Upstream.noRetries)
    }))
})
