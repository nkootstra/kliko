/**
 * The token keeper on its own (`src/operations/token.ts`), for orders of events
 * a lookup cannot set up through the collector: a refused token dropped while
 * a refresh is running, lookups whose request died (on Workers their timers
 * never fire again), a sign-up that outlasts its turn, and an interruption at
 * any step.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Clock from "effect/Clock"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import * as Ref from "effect/Ref"
import * as Scheduler from "effect/Scheduler"
import * as TestClock from "effect/testing/TestClock"
import { defaults } from "../src/Config.ts"
import { ABANDONED, makeTokens } from "../src/operations/token.ts"
import { UpstreamHttpError } from "../src/errors.ts"
import { noRetries } from "../src/Retry.ts"
import { FAKE_API_KEY } from "../src/Testing.ts"

const DEC_15 = Date.UTC(2026, 11, 15, 9)

/**
 * Runs `effect` while TestClock moves on 100 ms: a lookup waiting for another's sign-in looks again on its own timer
 * (`POLL` in `src/operations/token.ts`), so it moves only with the clock.
 */
const settled = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.flatMap(Effect.forkChild(effect), (fiber) => Effect.andThen(TestClock.adjust("100 millis"), Fiber.join(fiber)))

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

/**
 * Google's sign-in hosts, where the n-th sign-up (from 1) waits `before(n)` and then answers with `status(n)`: on 200
 * a fresh hour-long token `id-n`, on 429 a request to come back in ten minutes. Every refresh never answers.
 */
const scriptedGoogle = (before: (n: number) => Effect.Effect<void>, status: (n: number) => number = () => 200) =>
  Effect.gen(function*() {
    const signUps = yield* Ref.make(0)
    const client = HttpClient.make((request, url) =>
      Effect.gen(function*() {
        if (!url.pathname.endsWith("accounts:signUp")) return yield* Effect.never
        const n = yield* Ref.updateAndGet(signUps, (k) => k + 1)
        yield* before(n)
        const body = status(n) === 200 ? `{"idToken":"id-${n}","refreshToken":"refresh-${n}","expiresIn":"3600","localId":"u"}` : "{}"
        const headers = { "content-type": "application/json", ...(status(n) === 429 ? { "retry-after": "600" } : {}) }
        return HttpClientResponse.fromWeb(request, new Response(body, { status: status(n), headers }))
      })
    )
    const tokens = yield* makeTokens(client, { ...defaults, apiKey: Option.some(Redacted.make(FAKE_API_KEY)) }, noRetries)
    return { tokens, signUps: Ref.get(signUps) }
  })

/**
 * Runs `effect` as a lookup whose request has ended, as on Workers: it reads the clock, but none of its timers fires
 * again, so it never looks again or gives up.
 */
const deadTimers = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Clock.clockWith((clock) =>
    Effect.provideService(effect, Clock.Clock, {
      currentTimeMillisUnsafe: () => clock.currentTimeMillisUnsafe(),
      currentTimeMillis: clock.currentTimeMillis,
      currentTimeNanosUnsafe: () => clock.currentTimeNanosUnsafe(),
      currentTimeNanos: clock.currentTimeNanos,
      monotonicTimeNanosUnsafe: () => clock.monotonicTimeNanosUnsafe(),
      monotonicTimeNanos: clock.monotonicTimeNanos,
      sleep: () => Effect.never
    }))

/** The token `fiber` has by now, if it has one. */
const tokenNow = <E>(fiber: Fiber.Fiber<Redacted.Redacted<string>, E>) => {
  const exit = fiber.pollUnsafe()
  return exit !== undefined && Exit.isSuccess(exit) ? Redacted.value(exit.value) : undefined
}

describe("token keeper", () => {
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
      yield* settled(Fiber.interrupt(interrupted))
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
      yield* settled(Fiber.interrupt(refreshing))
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

describe("token keeper, when a lookup's request dies", () => {
  for (const dead of [1, 2]) {
    it.effect(`${dead} waiting lookup(s) whose timers never fire again hold up nobody after them`, () =>
      Effect.gen(function*() {
        yield* TestClock.setTime(DEC_15)
        const { tokens, signUps } = yield* scriptedGoogle(() => Effect.sleep("2 seconds"))
        const first = yield* Effect.forkChild(tokens.current)
        yield* TestClock.adjust("100 millis")
        for (let i = 0; i < dead; i++) yield* Effect.forkChild(deadTimers(tokens.current))
        yield* TestClock.adjust("100 millis")
        yield* TestClock.adjust("2 seconds")
        assert.strictEqual(tokenNow(first), "id-1")
        const next = yield* Effect.forkChild(tokens.current)
        yield* TestClock.adjust("100 millis")
        assert.strictEqual(tokenNow(next), "id-1", "the next lookup has the token at once")
        assert.strictEqual(yield* signUps, 1)
      }))
  }

  it.effect("a turn held past ABANDONED passes to a waiting lookup, and not before", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_15)
      // The first sign-up belongs to a request that died: its timers never fire, so it never finishes or gives up.
      // Detached, as nothing can end it: even its cooldown on interruption waits on a timer.
      const { tokens, signUps } = yield* scriptedGoogle((n) => n === 1 ? Effect.never : Effect.void)
      yield* Effect.forkDetach(deadTimers(tokens.current))
      yield* TestClock.adjust("100 millis")
      const waiting = yield* Effect.forkChild(tokens.current)
      yield* TestClock.adjust(Duration.subtract(ABANDONED, Duration.millis(200)))
      assert.isUndefined(waiting.pollUnsafe(), "still waiting just before the turn is abandoned")
      yield* TestClock.adjust("200 millis")
      assert.strictEqual(tokenNow(waiting), "id-2", "the waiting lookup takes the abandoned turn and signs in")
      assert.strictEqual(yield* signUps, 2)
    }))
})

describe("token keeper, when a sign-up ignores interruption and outlasts its turn", () => {
  /** The first sign-up takes 25 seconds and cannot be cut short; the second waits `second`, then answers `status`. */
  const lateFirst = (second: Duration.Input, status = 200) =>
    scriptedGoogle((n) => n === 1 ? Effect.uninterruptible(Effect.sleep("25 seconds")) : Effect.sleep(second), (n) => n === 1 ? 200 : status)

  it.effect("the late holder never replaces the session the next holder signed in", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_15)
      const { tokens, signUps } = yield* lateFirst(0)
      yield* Effect.forkChild(tokens.current)
      yield* TestClock.adjust("100 millis")
      const second = yield* Effect.forkChild(tokens.current)
      yield* TestClock.adjust("21 seconds")
      assert.strictEqual(tokenNow(second), "id-2", "the next lookup takes the abandoned turn and signs in")
      yield* TestClock.adjust("5 seconds")
      assert.strictEqual(Redacted.value(yield* settled(tokens.current)), "id-2", "the late sign-up changed nothing")
      assert.strictEqual(yield* signUps, 2)
    }))

  it.effect("the late holder never lets go of the next holder's turn", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_15)
      const { tokens, signUps } = yield* lateFirst("5 seconds")
      yield* Effect.forkChild(tokens.current)
      yield* TestClock.adjust("100 millis")
      const second = yield* Effect.forkChild(tokens.current)
      yield* TestClock.adjust("22 seconds")
      const third = yield* Effect.forkChild(tokens.current)
      yield* TestClock.adjust("3500 millis")
      assert.isUndefined(third.pollUnsafe(), "the third lookup still waits for the second's sign-up")
      assert.strictEqual(yield* signUps, 2)
      yield* TestClock.adjust("1 second")
      assert.strictEqual(tokenNow(second), "id-2")
      assert.strictEqual(tokenNow(third), "id-2")
      assert.strictEqual(yield* signUps, 2)
    }))

  it.effect("the late holder never ends the cooldown a refusal started meanwhile", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_15)
      const { tokens, signUps } = yield* lateFirst(0, 429)
      yield* Effect.forkChild(tokens.current)
      yield* TestClock.adjust("100 millis")
      const second = yield* Effect.forkChild(Effect.flip(tokens.current))
      yield* TestClock.adjust("21 seconds")
      assert.strictEqual((yield* Fiber.join(second))._tag, "UpstreamHttpError")
      // Past the late holder's own one-minute cooldown, inside Google's ten minutes.
      yield* TestClock.adjust("3 minutes")
      const next = yield* settled(Effect.flip(tokens.current))
      assert.strictEqual(next._tag, "UpstreamHttpError", "still told Google limits us")
      assert.strictEqual(yield* signUps, 2, "Google is not asked again")
    }))
  it.effect("a refusal the late holder meets still starts the cooldown, and the next holder keeps it", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_15)
      // The first sign-up belongs to a request whose timers never fire, so nothing cuts it short; Google answers it,
      // with a 429, only after the next lookup has taken the turn and is signing in.
      const answer = yield* Deferred.make<void>()
      const { tokens, signUps } = yield* scriptedGoogle((n) => n === 1 ? Deferred.await(answer) : Effect.sleep("5 seconds"), (n) => n === 1 ? 429 : 200)
      yield* Effect.forkChild(deadTimers(tokens.current))
      yield* TestClock.adjust("100 millis")
      const second = yield* Effect.forkChild(Effect.exit(tokens.current))
      yield* TestClock.adjust("22 seconds")
      yield* Deferred.succeed(answer, undefined)
      yield* TestClock.adjust("5 seconds")
      assert.isDefined(second.pollUnsafe(), "the next holder has finished")
      const next = yield* settled(Effect.flip(tokens.current))
      assert.strictEqual(next._tag, "UpstreamHttpError", "still told Google limits us")
      assert.strictEqual(yield* signUps, 2, "Google is not asked again")
    }))
})

describe("token keeper, when a lookup is interrupted at any step", () => {
  /**
   * A scheduler that interrupts the first fiber it runs (the lookup) before its `step`-th step, counting the steps
   * of the fibers it forks too: there it yields, and is interrupted while yielded, as an interruption from another
   * fiber lands. It asks for no other yields, so a try costs one pass over the lookup's steps, not one turn per step.
   */
  class InterruptAt extends Scheduler.MixedScheduler {
    steps = 0
    first: Fiber.Fiber<unknown, unknown> | undefined
    constructor(readonly step: number) {
      super()
    }
    override shouldYield(fiber: Fiber.Fiber<unknown, unknown>) {
      this.first ??= fiber
      if (this.steps++ !== this.step) return super.shouldYield(fiber)
      const first = this.first
      queueMicrotask(() => first.interruptUnsafe())
      return true
    }
  }

  for (const signedIn of [true, false]) {
    it.effect(`never leaves the keeper held (${signedIn ? "a fresh token kept" : "signing in"})`, () =>
      Effect.gen(function*() {
        // Tries each step in turn, until the lookup finishes before its step comes: then every step it has was tried
        // (44 with a fresh token, 328 signing in, today).
        let finished = false
        let step = 0
        for (; !finished && step < 2000; step++) {
          yield* TestClock.setTime(DEC_15)
          const { tokens } = yield* scriptedGoogle(() => Effect.void)
          if (signedIn) yield* tokens.current
          // Another lookup holds the keeper first, so the interrupted one also waits its turn.
          const other = yield* Effect.forkChild(tokens.invalidate(Redacted.make("other")))
          const scheduler = new InterruptAt(step)
          const lookup = yield* Effect.forkChild(Effect.provideService(tokens.current, Scheduler.Scheduler, scheduler))
          // An interrupted sign-in's cooldown waits on the clock before it takes the keeper.
          for (let i = 0; i < 100 && (lookup.pollUnsafe() === undefined || other.pollUnsafe() === undefined); i++) {
            yield* TestClock.adjust("10 millis")
          }
          assert.isDefined(lookup.pollUnsafe(), `interrupted at step ${step}, the lookup ends`)
          assert.isDefined(other.pollUnsafe(), `interrupted at step ${step}, the other lookup ends`)
          finished = scheduler.steps <= step
          const next = yield* Effect.forkChild(Effect.exit(tokens.current))
          yield* TestClock.adjust("100 millis")
          assert.isDefined(next.pollUnsafe(), `interrupted at step ${step}, the next lookup is answered at once`)
        }
        assert.isTrue(finished, `the lookup finishes within ${step} steps`)
      }))
  }
})
