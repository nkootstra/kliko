/**
 * The token keeper on its own (`src/operations/token.ts`), for orders of events
 * a lookup cannot set up through the collector: a refused token dropped while
 * a refresh is running.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import * as TestClock from "effect/testing/TestClock"
import { defaults } from "../src/Config.ts"
import { COOLDOWN, makeTokens } from "../src/operations/token.ts"
import { UpstreamHttpError } from "../src/errors.ts"
import { noRetries } from "../src/Retry.ts"
import { FAKE_API_KEY } from "../src/Testing.ts"

const DEC_15 = Date.UTC(2026, 11, 15, 9)

/** Google's sign-in hosts: a sign-up answers with a fresh hour-long token; every refresh never answers. */
const google = Effect.gen(function*() {
  const asked = yield* Ref.make<ReadonlyArray<string>>([])
  const client = HttpClient.make((request, url) =>
    Effect.gen(function*() {
      const kind = url.pathname.endsWith("accounts:signUp") ? "signUp" : "refresh"
      const n = (yield* Ref.updateAndGet(asked, (list) => [...list, kind])).length
      if (kind === "refresh") return yield* Effect.never
      return HttpClientResponse.fromWeb(request, new Response(`{"idToken":"id-${n}","refreshToken":"refresh-${n}","expiresIn":"3600","localId":"u"}`, {
        status: 200,
        headers: { "content-type": "application/json" }
      }))
    })
  )
  const tokens = yield* makeTokens(client, { ...defaults, apiKey: Option.some(Redacted.make(FAKE_API_KEY)) }, noRetries)
  return { tokens, asked: Ref.get(asked) }
})

/** Google's sign-in hosts: a sign-up answers; the first refresh never answers, every later one is refused (403: the key). */
const refusingGoogle = Effect.gen(function*() {
  const asked = yield* Ref.make<ReadonlyArray<string>>([])
  const client = HttpClient.make((request, url) =>
    Effect.gen(function*() {
      const kind = url.pathname.endsWith("accounts:signUp") ? "signUp" : "refresh"
      const list = yield* Ref.updateAndGet(asked, (all) => [...all, kind])
      if (kind === "refresh" && list.filter((k) => k === "refresh").length === 1) return yield* Effect.never
      if (kind === "refresh") return HttpClientResponse.fromWeb(request, new Response("{}", { status: 403, headers: { "content-type": "application/json" } }))
      return HttpClientResponse.fromWeb(request, new Response(`{"idToken":"id-1","refreshToken":"refresh-1","expiresIn":"3600","localId":"u"}`, {
        status: 200,
        headers: { "content-type": "application/json" }
      }))
    })
  )
  const tokens = yield* makeTokens(client, { ...defaults, apiKey: Option.some(Redacted.make(FAKE_API_KEY)) }, noRetries)
  return { tokens, asked: Ref.get(asked) }
})

const refusal = Schema.Struct({
  gap: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 120_000 })),
  retryAfter: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 300 }))
})

describe("token keeper", () => {
  it.effect.prop(
    "a running cooldown is never shortened: it ends at the latest end of every refusal",
    // At most 20 refusals and the closing pair: 42 minutes and a 5-minute cooldown stay inside the first token's hour.
    { refusals: Schema.Array(refusal).check(Schema.isMaxLength(20)), shorterAfter: refusal.fields.gap },
    ({ refusals, shorterAfter }) =>
      Effect.gen(function*() {
        yield* TestClock.setTime(DEC_15)
        const { tokens, asked } = yield* google
        yield* tokens.current
        let at = 0
        let end = 0
        // Always closes with a five-minute refusal, then, while it still runs, a one-minute one.
        for (const { gap, retryAfter } of [...refusals, { gap: 0, retryAfter: 300 }, { gap: shorterAfter, retryAfter: 0 }]) {
          yield* TestClock.adjust(gap)
          at += gap
          end = Math.max(end, at + Math.max(Duration.toMillis(COOLDOWN), retryAfter * 1000))
          yield* tokens.refused(new UpstreamHttpError({ operation: "address", status: 429, retryAfterSeconds: retryAfter }))
        }
        yield* TestClock.adjust(end - 1 - at)
        assert.isTrue(Exit.isFailure(yield* Effect.exit(tokens.current)), "still cooling down just before the latest end")
        yield* TestClock.adjust(1)
        assert.isTrue(Exit.isSuccess(yield* Effect.exit(tokens.current)), "over at the latest end")
        assert.deepStrictEqual(yield* asked, ["signUp"])
      })
  )

  it.effect("an interrupted sign-in never replaces the cooldown a refused key started meanwhile", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_15)
      const { tokens, asked } = yield* refusingGoogle
      yield* tokens.current
      // Within five minutes of expiry: the next lookup refreshes, and that refresh never answers.
      yield* TestClock.adjust("56 minutes")
      const interrupted = yield* Effect.forkChild(tokens.current)
      yield* TestClock.adjust("1 second")
      // Another lookup waits for the lock, then signs in itself once the first lets go, and Google refuses the key.
      const waiting = yield* Effect.forkChild(Effect.flip(tokens.current))
      yield* TestClock.adjust("1 second")
      yield* Fiber.interrupt(interrupted)
      const refused = yield* Fiber.join(waiting)
      assert.strictEqual(refused._tag, "UpstreamHttpError", "the waiting lookup is told the key is refused")
      assert.deepStrictEqual(yield* asked, ["signUp", "refresh", "refresh"])
      const next = yield* Effect.flip(tokens.current)
      assert.strictEqual(next._tag, "UpstreamHttpError", "the next lookup is still told the key is refused, not a timeout")
      assert.deepStrictEqual(yield* asked, ["signUp", "refresh", "refresh"], "Google is not asked again during the cooldown")
    }))

  it.effect("a lookup interrupted during a refresh starts the cooldown, even when a refused token was dropped meanwhile", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_15)
      const { tokens, asked } = yield* google
      const old = yield* tokens.current
      // Within five minutes of expiry: the next lookup refreshes, and the refresh never answers.
      yield* TestClock.adjust("56 minutes")
      const refreshing = yield* Effect.forkChild(tokens.current)
      yield* TestClock.adjust("1 second")
      // Meanwhile BurgerPortaal refused the old token to another lookup, which drops it (it waits for the refresh).
      const dropping = yield* Effect.forkChild(tokens.invalidate(old))
      yield* TestClock.adjust("1 second")
      yield* Fiber.interrupt(refreshing)
      yield* Fiber.join(dropping)
      const next = yield* Effect.forkChild(Effect.exit(tokens.current))
      yield* TestClock.adjust("31 seconds")
      assert.isTrue(Exit.isFailure(yield* Fiber.join(next)), "the next lookup fails")
      assert.deepStrictEqual(yield* asked, ["signUp", "refresh"], "Google is not asked again during the cooldown")
    }))

  it.effect("a longer cooldown replaces a shorter one that is running", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_15)
      const { tokens, asked } = yield* google
      yield* tokens.current
      // BurgerPortaal refused the renewed token: a one-minute cooldown runs.
      yield* tokens.refused(new UpstreamHttpError({ operation: "address", status: 401, retryAfterSeconds: null }))
      // Then a refusal that says to come back in ten minutes.
      yield* tokens.refused(new UpstreamHttpError({ operation: "address", status: 429, retryAfterSeconds: 600 }))
      yield* TestClock.adjust("61 seconds")
      const at61 = yield* Effect.exit(tokens.current)
      assert.isTrue(Exit.isFailure(at61), "still cooling down at 61 seconds")
      yield* TestClock.adjust("540 seconds")
      assert.isTrue(Exit.isSuccess(yield* Effect.exit(tokens.current)), "over after ten minutes")
      assert.deepStrictEqual(yield* asked, ["signUp"])
    }))
})
