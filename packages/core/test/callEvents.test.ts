/**
 * CallEvents: what one call asked of the cache, for its log line. Each lookup
 * is recorded once with its collector (or locator), kind and outcome, never
 * its key or address; and recording changes nothing the cache does.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Deferred from "effect/Deferred"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as HttpClientError from "effect/http/HttpClientError"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as KVS from "effect/persistence/KeyValueStore"
import * as Redacted from "effect/Redacted"
import * as Ref from "effect/Ref"
import * as Schedule from "effect/Schedule"
import { TestClock } from "effect/testing"
import {
  AddressNotFound,
  Calendar,
  CallEvents,
  type Collector,
  CollectorUnavailable,
  InFlight,
  Locator,
  PlainDate,
  ResponseCache,
  SealedStore,
  Testing,
  Upstream
} from "../src/index.ts"

const secret = Redacted.make(SealedStore.CacheSecret.make("a-test-secret-that-is-long-enough-1234"))
const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))

/** An in-memory KV that counts its reads and writes. */
const countingStore = Effect.gen(function*() {
  const counts = yield* Ref.make({ reads: 0, writes: 0 })
  const inner = Context.get(yield* Layer.build(KVS.layerMemory), KVS.KeyValueStore)
  const store = KVS.KeyValueStore.of({
    ...inner,
    get: (key) => Effect.andThen(Ref.update(counts, (c) => ({ ...c, reads: c.reads + 1 })), inner.get(key)),
    set: (key, value) => Effect.andThen(Ref.update(counts, (c) => ({ ...c, writes: c.writes + 1 })), inner.set(key, value))
  })
  return { layer: Layer.succeed(KVS.KeyValueStore, store), counts: Ref.get(counts) }
})

const cached = <A, E>(
  collector: Collector.WasteCollector,
  body: Effect.Effect<A, E, Calendar.Calendar>,
  store: Layer.Layer<KVS.KeyValueStore> = KVS.layerMemory
) =>
  body.pipe(
    Effect.provide(
      Calendar.layerOf(collector).pipe(
        Layer.provide(ResponseCache.layer({ secret })),
        Layer.provide(Testing.layerLocator()),
        Layer.provide(store)
      )
    )
  )

/** One tool call's worth: resolve the address and read the next week. */
const call = Effect.gen(function*() {
  const calendar = yield* Calendar.Calendar
  const home = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })
  return yield* calendar.upcoming(home, { days: 7 })
})

/** Runs `effect` as one call and returns its events with its exit. */
const collected = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function*() {
    const seen = yield* Ref.make<{ events: ReadonlyArray<CallEvents.Event>; failed: boolean }>({ events: [], failed: false })
    const exit = yield* Effect.exit(
      CallEvents.collect(effect, (events, exit) => Ref.set(seen, { events, failed: Exit.isFailure(exit) }))
    )
    return { exit, ...(yield* Ref.get(seen)) }
  })

const outcomes = (events: ReadonlyArray<CallEvents.Event>) => events.map((e) => `${e.source}:${e.kind}:${e.outcome}`)

describe("CallEvents", () => {
  it.effect("records each lookup once: upstream the first time, the store the next", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T08:00:00Z")
      const fake = yield* Testing.makeFake()
      const [cold, warm] = yield* cached(fake, Effect.all([collected(call), collected(call)]))
      assert.deepStrictEqual(outcomes(cold.events), [
        "fake-register:municipality:miss",
        "fake:address:miss",
        "fake:schedule:miss"
      ])
      assert.deepStrictEqual(outcomes(warm.events), [
        "fake-register:municipality:hit",
        "fake:address:hit",
        "fake:schedule:hit"
      ])
    }))

  it.effect("a stale entry standing in is stale; an outage with nothing to stand in is fail", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T08:00:00Z")
      const fake = yield* Testing.makeFake()
      const [stale, failed] = yield* cached(
        fake,
        Effect.gen(function*() {
          yield* collected(call)
          yield* fake.setDown(true)
          yield* TestClock.adjust("1 day")
          const stale = yield* collected(call)
          yield* TestClock.adjust("8 days")
          return [stale, yield* collected(call)] as const
        })
      )
      assert.deepStrictEqual(outcomes(stale.events).slice(1), ["fake:address:hit", "fake:schedule:stale"])
      assert.isTrue(Exit.isSuccess(stale.exit))
      assert.deepStrictEqual(outcomes(failed.events).slice(1), ["fake:address:hit", "fake:schedule:fail"])
      assert.isTrue(failed.failed && Exit.isFailure(failed.exit), "the call still fails, and done sees it")
    }))

  it.effect("a not-found answer is a miss, not a failure", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T08:00:00Z")
      const fake = yield* Testing.makeFake()
      const missing = yield* cached(
        fake,
        collected(Effect.flatMap(Calendar.Calendar, (c) => c.resolve({ postCode: "0000ZZ", houseNumber: 999 })))
      )
      assert.deepStrictEqual(outcomes(missing.events).slice(1), ["fake:address:miss"])
      assert.isTrue(Exit.isFailure(missing.exit))
    }))

  it.effect("a range outside the cached window is uncached, or fail when the collector is down", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T08:00:00Z")
      const fake = yield* Testing.makeFake()
      const farOff = collected(Effect.gen(function*() {
        const calendar = yield* Calendar.Calendar
        const home = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })
        return yield* calendar.on(home, PlainDate.PlainDate.make("2028-06-01"))
      }))
      const [far, down] = yield* cached(fake, Effect.gen(function*() {
        const far = yield* farOff
        yield* fake.setDown(true)
        return [far, yield* farOff] as const
      }))
      assert.include(outcomes(far.events), "fake:schedule:uncached")
      assert.include(outcomes(down.events), "fake:schedule:fail")
    }))

  it.effect("a fail records its reason, the enum value alone, at every site: a lookup, a range past the window, the locator", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T08:00:00Z")
      const fails = (events: ReadonlyArray<CallEvents.Event>) =>
        events.filter((e) => e.outcome === "fail").map((e) => `${e.source}:${e.kind}:${e.reason}`)

      // A cached lookup, the collector down from the start: its address lookup fails.
      const cold = yield* Testing.makeFake()
      yield* cold.setDown(true, "unreadable")
      const lookup = yield* cached(cold, collected(call))
      assert.deepStrictEqual(fails(lookup.events), ["fake:address:unreadable"])
      assert.deepStrictEqual(CallEvents.failures(lookup.events), { unreadable: 1 })

      // A range past the cached window, sent to the collector unasked while it is down.
      const fake = yield* Testing.makeFake()
      const farOff = collected(Effect.gen(function*() {
        const calendar = yield* Calendar.Calendar
        const home = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })
        return yield* calendar.on(home, PlainDate.PlainDate.make("2028-06-01"))
      }))
      const far = yield* cached(fake, Effect.andThen(Effect.andThen(farOff, fake.setDown(true, "notPublished")), farOff))
      assert.deepStrictEqual(fails(far.events), ["fake:schedule:notPublished"])
      assert.deepStrictEqual(CallEvents.failures(far.events), { notPublished: 1 })

      // The locator down: no collector is asked.
      const locator = yield* Testing.makeLocator()
      yield* locator.setDown(true, "tooManyAddresses")
      const located = yield* collected(call).pipe(
        Effect.provide(
          Calendar.layerOf(yield* Testing.makeFake()).pipe(
            Layer.provide(ResponseCache.layer({ secret })),
            Layer.provide(Layer.succeed(Locator.Locator, locator)),
            Layer.provide(KVS.layerMemory)
          )
        )
      )
      assert.deepStrictEqual(fails(located.events), ["fake-register:municipality:tooManyAddresses"])
      assert.deepStrictEqual(CallEvents.failures(located.events), { tooManyAddresses: 1 })
    }))

  it.effect("never records a key, postcode, number or address id", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T08:00:00Z")
      const fake = yield* Testing.makeFake()
      const { events } = yield* cached(fake, collected(call))
      const text = JSON.stringify(events)
      assert.notInclude(text, "0000ZZ")
      assert.notInclude(text, "1000000001", "the fake's address id")
      assert.notInclude(text, "Teststraat")
      assert.deepStrictEqual(events.map((e) => Object.keys(e).sort()), events.map(() => ["kind", "ms", "outcome", "source"]))
    }))

  it.effect("changes nothing: the same answers, collector calls and store reads and writes with or without a listener", () =>
    Effect.gen(function*() {
      const run = (listen: boolean) =>
        Effect.gen(function*() {
          yield* at("2026-12-10T08:00:00Z")
          const fake = yield* Testing.makeFake()
          const kv = yield* countingStore
          const once = listen ? Effect.map(collected(call), (c) => c.exit) : Effect.exit(call)
          const answers = yield* cached(
            fake,
            Effect.gen(function*() {
              const first = yield* once
              const second = yield* once
              yield* fake.setDown(true)
              yield* TestClock.adjust("1 day")
              return [first, second, yield* once]
            }),
            kv.layer
          )
          return { answers, store: yield* kv.counts, collector: yield* fake.calls }
        })
      const quiet = yield* run(false)
      const listened = yield* run(true)
      assert.deepStrictEqual(listened, quiet)
      assert.deepStrictEqual(quiet.store, { reads: 9, writes: 3 }, "three calls: 3 reads each, 3 writes on the first")
    }))

  it.effect("outside a call, record does nothing", () =>
    Effect.gen(function*() {
      yield* CallEvents.record({ source: "fake", kind: "address", outcome: "hit" })
      const { events } = yield* collected(Effect.void)
      assert.deepStrictEqual(events, [])
    }))

  it.effect("two calls running at once each keep their own events, a forked child's included", () =>
    Effect.gen(function*() {
      const event = (source: string): CallEvents.Event => ({ source, kind: "schedule", outcome: "hit" })
      const aStarted = yield* Deferred.make<void>()
      const bRecorded = yield* Deferred.make<void>()
      const kept = yield* Ref.make<Record<string, ReadonlyArray<string>>>({})
      const keep = (name: string) => (events: ReadonlyArray<CallEvents.Event>) =>
        Ref.update(kept, (all) => ({ ...all, [name]: events.map((e) => e.source) }))
      // A records, lets B run, then records again from a child fiber; B records between A's two.
      const a = CallEvents.collect(
        Effect.gen(function*() {
          yield* CallEvents.record(event("a1"))
          yield* Deferred.succeed(aStarted, undefined)
          yield* Deferred.await(bRecorded)
          yield* Fiber.join(yield* Effect.forkChild(CallEvents.record(event("a2"))))
        }),
        keep("a")
      )
      const b = CallEvents.collect(
        Effect.gen(function*() {
          yield* Deferred.await(aStarted)
          yield* CallEvents.record(event("b1"))
          yield* Deferred.succeed(bRecorded, undefined)
        }),
        keep("b")
      )
      yield* Effect.all([a, b, CallEvents.record(event("outside"))], { concurrency: "unbounded" })
      assert.deepStrictEqual(yield* Ref.get(kept), { a: ["a1", "a2"], b: ["b1"] }, "and the record outside any call is dropped")
    }))

  it.effect("a collector that refuses for good is a failure too, not a miss", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T08:00:00Z")
      const fake = yield* Testing.makeFake()
      const refusing: Collector.WasteCollector = {
        ...fake,
        schedules: () => Effect.fail(new CollectorUnavailable({ collector: fake.name, transient: false, reason: "refused", detail: "rejected" }))
      }
      const { events } = yield* cached(refusing, collected(call))
      assert.deepStrictEqual(outcomes(events).slice(1), ["fake:address:miss", "fake:schedule:fail"])
    }))
})

describe("CallEvents.attempt: a call's requests to upstream, by how each ended", () => {
  const request = HttpClientRequest.get("https://upstream.test/calendar")
  type Reply = number | "hang" | "network" | "garbled"
  /** `Upstream.send` over scripted replies, one per attempt (the last repeats). */
  const sent = (
    replies: ReadonlyArray<Reply>,
    policy: Schedule.Schedule<unknown, unknown> = Upstream.budgeted(Schedule.recurs(3), Duration.seconds(10))
  ) =>
    Effect.flatMap(Ref.make(0), (n) =>
      Upstream.send(
        Effect.flatMap(Ref.getAndUpdate(n, (i) => i + 1), (i) => {
          const reply = replies[Math.min(i, replies.length - 1)] ?? "hang"
          return reply === "hang"
            ? Effect.never
            : reply === "network"
            ? Effect.fail(new HttpClientError.HttpClientError({ reason: new HttpClientError.TransportError({ request, description: "reset" }) }))
            : Effect.succeed(HttpClientResponse.fromWeb(request, new Response(reply === "garbled" ? "<html>" : "{}", { status: reply === "garbled" ? 200 : reply })))
        }),
        (response): Effect.Effect<unknown, Upstream.UpstreamError | AddressNotFound> =>
          response.status === 404
            ? Effect.fail(new AddressNotFound({ postCode: "0000ZZ", houseNumber: "1" }))
            : response.status !== 200
            ? Effect.flatMap(Upstream.httpError("calendar", response), Effect.fail)
            : Upstream.readJson("calendar", response),
        {
          operation: "calendar",
          timeout: Duration.seconds(10),
          policy,
          retryable: (error) => !(error instanceof AddressNotFound) && Upstream.isRetryable(error),
          log: "test request failed"
        }
      ))
  /** Runs `effect` as one call, moving the clock past every timeout; the attempts it counted. */
  const counted = <A, E>(effect: Effect.Effect<A, E>) =>
    Effect.gen(function*() {
      const seen = yield* Ref.make(CallEvents.noAttempts)
      const fiber = yield* Effect.forkChild(Effect.exit(CallEvents.collect(effect, (_events, _exit, attempts) => Ref.set(seen, attempts))))
      yield* TestClock.adjust("1 minute")
      yield* Fiber.join(fiber)
      return yield* Ref.get(seen)
    })

  it.effect("counts every attempt, retries included, by how it ended", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* counted(sent(["hang", 503, "network", 200])), { ...CallEvents.noAttempts, timeout: 1, http5xx: 1, network: 1, ok: 1 })
      assert.deepStrictEqual(yield* counted(sent([400])), { ...CallEvents.noAttempts, http4xx: 1 })
      assert.deepStrictEqual(yield* counted(sent([302])), { ...CallEvents.noAttempts, http3xx: 1 })
      // A status below 300 the SDK did not expect (a partial answer, say) is an answer it could not read.
      assert.deepStrictEqual(yield* counted(sent([206])), { ...CallEvents.noAttempts, unreadable: 1 })
      assert.deepStrictEqual(yield* counted(sent(["garbled"])), { ...CallEvents.noAttempts, unreadable: 1 })
      // An answer the SDK reads as "not found" is an answer.
      assert.deepStrictEqual(yield* counted(sent([404])), { ...CallEvents.noAttempts, ok: 1 })
      assert.strictEqual(CallEvents.total({ ...CallEvents.noAttempts, timeout: 1, ok: 2, http3xx: 1, interrupted: 1 }), 5)
    }))

  it.effect("outside a call nothing is counted, and two calls never count each other's", () =>
    Effect.gen(function*() {
      // Requests outside any call land nowhere: a call that follows them counts none.
      yield* sent([200])
      yield* sent([503, 200]).pipe(Effect.forkChild, Effect.tap(() => TestClock.adjust("1 minute")), Effect.flatMap(Fiber.join))
      assert.deepStrictEqual(yield* counted(Effect.void), CallEvents.noAttempts)
      const [a, b] = yield* Effect.all([counted(sent([200])), counted(Effect.void)], { concurrency: "unbounded" })
      assert.deepStrictEqual([a, b], [{ ...CallEvents.noAttempts, ok: 1 }, CallEvents.noAttempts])
    }))

  it.effect("an attempt cut off before it ends is counted, as interrupted: one request fails, its sibling is cut off", () =>
    Effect.gen(function*() {
      // The 400 comes a second in, while its sibling's request is surely under way.
      const both = Effect.all([Effect.andThen(Effect.sleep("1 second"), sent([400])), sent(["hang"])], { concurrency: "unbounded" })
      const attempts = yield* counted(both)
      assert.deepStrictEqual(attempts, { ...CallEvents.noAttempts, http4xx: 1, interrupted: 1 })
      assert.strictEqual(CallEvents.total(attempts), 2)
    }))

  it.effect("a call cut off while it waits to retry counts the attempts it made, and no interrupted one: none was under way", () =>
    Effect.gen(function*() {
      const seen = yield* Ref.make(CallEvents.noAttempts)
      // A 503, then a five-second wait before the retry; the call is cut off a second into the wait.
      const waiting = sent([503, 200], Schedule.spaced("5 seconds"))
      const fiber = yield* Effect.forkChild(Effect.exit(CallEvents.collect(Effect.timeout(waiting, "1 second"), (_events, _exit, attempts) => Ref.set(seen, attempts))))
      yield* TestClock.adjust("1 minute")
      yield* Fiber.join(fiber)
      assert.deepStrictEqual(yield* Ref.get(seen), { ...CallEvents.noAttempts, http5xx: 1 })
    }))

  it.effect("a fetch another call shares counts in the call that made it, once", () =>
    Effect.gen(function*() {
      const shared = yield* InFlight.make<unknown, Upstream.UpstreamError | AddressNotFound>()
      const gate = yield* Deferred.make<void>()
      const load = Effect.andThen(Deferred.await(gate), sent([200]))
      const opts = { expired: () => new AddressNotFound({ postCode: "0000ZZ", houseNumber: "2" }) }
      // Each call collects without moving the clock: a minute on (as `counted` moves it) is past InFlight's
      // deadline, so the waiter would find the leader's entry dropped and fetch on its own.
      const call = (effect: Effect.Effect<unknown, unknown>) =>
        Effect.flatMap(Ref.make(CallEvents.noAttempts), (seen) =>
          Effect.andThen(Effect.exit(CallEvents.collect(effect, (_events, _exit, attempts) => Ref.set(seen, attempts))), Ref.get(seen)))
      const leader = yield* Effect.forkChild(call(shared.run("k", load, opts)))
      yield* Effect.repeat(Effect.yieldNow, { times: 20 })
      const waiter = yield* Effect.forkChild(call(shared.run("k", load, opts)))
      yield* Effect.repeat(Effect.yieldNow, { times: 20 })
      yield* Deferred.succeed(gate, undefined)
      // The waiter looks every 10 ms.
      yield* TestClock.adjust("10 millis")
      const [mine, theirs] = [yield* Fiber.join(leader), yield* Fiber.join(waiter)]
      assert.deepStrictEqual([mine.ok, theirs.ok], [1, 0])
    }))
})

describe("CallEvents: how long each lookup waited on upstream", () => {
  /** The fake collector, its address answered after 1.2 s and its windows after 3 s (down or not). */
  const slowFake = Effect.gen(function*() {
    yield* at("2026-12-10T08:00:00Z")
    const fake = yield* Testing.makeFake()
    const slow: Collector.WasteCollector = {
      ...fake,
      findAddresses: (query) => Effect.delay(fake.findAddresses(query), "1200 millis"),
      schedules: (query) => Effect.delay(fake.schedules(query), "3 seconds")
    }
    return { fake, slow }
  })
  /**
   * Waits, in real time, until `ready` holds: checked every millisecond, given up after 3 s with `what` (the test then
   * fails, never hangs). Synchronises on the event itself, never on a count of scheduler turns, so a slow runner or
   * slow crypto only makes it wait longer.
   */
  const until = (ready: (clock: TestClock.TestClock) => boolean, what: string) =>
    TestClock.testClockWith((clock) => {
      const look: Effect.Effect<void> = Effect.suspend(() => ready(clock) ? Effect.void : Effect.andThen(Effect.sleep("1 millis"), look))
      return clock.withLive(
        Effect.timeoutOrElse(look, { duration: "3 seconds", orElse: () => Effect.die(new Error(`waited 3 s for ${what}`)) })
      )
    })
  /** Whether a sleep ends exactly `wait` ms from the clock's now: a fiber's wait of that length has begun. */
  const sleeping = (wait: number) => (clock: TestClock.TestClock) => {
    const { timestamp, sleeps } = clock.stateUnsafe()
    return sleeps.some(([at]) => at === timestamp + wait)
  }
  /**
   * Once a wait of `wait` ms has begun (or `fiber` is done, which needs no more time), moves the clock exactly to its
   * end: the lookup that began it read the clock at the same instant, so its time is exact.
   */
  const jump = <A, E>(fiber: Fiber.Fiber<A, E>, wait: number) =>
    Effect.gen(function*() {
      yield* until((clock) => fiber.pollUnsafe() !== undefined || sleeping(wait)(clock), `a ${wait} ms wait to begin`)
      if (fiber.pollUnsafe() === undefined) yield* TestClock.adjust(Duration.millis(wait))
    })
  /** Runs `effect` with the clock moved by each of `waits` in turn, each once it has begun: the waits its lookups make. */
  const timed = <A, E, R>(effect: Effect.Effect<A, E, R>, waits: ReadonlyArray<number>) =>
    Effect.gen(function*() {
      const fiber = yield* Effect.forkChild(effect)
      yield* Effect.forEach(waits, (wait) => jump(fiber, wait), { discard: true })
      yield* until(() => fiber.pollUnsafe() !== undefined, `the call to end after ${waits.join(" + ")} ms`)
      yield* written
      return yield* Fiber.join(fiber)
    })
  /** The waits of a cold call: the address (1.2 s), then the window (3 s). */
  const COLD = [1200, 3000]
  /** Cache writes handed off and not yet landed. */
  let pending = 0
  /** Hands a write off, as the Worker's `waitUntil` does, counting it until it lands. */
  const defer = (write: Effect.Effect<void>) =>
    Effect.suspend(() => {
      pending += 1
      return Effect.asVoid(Effect.forkDetach(Effect.ensuring(write, Effect.sync(() => { pending -= 1 }))))
    })
  /** Waits until every handed-off write has landed, so the next call finds what this one stored. */
  const written = until(() => pending === 0, "the cache writes to land")
  /** `cached`, with writes deferred as the Worker defers them (`waitUntil`): they are not in a lookup's time there. */
  const cached = <A, E>(collector: Collector.WasteCollector, body: Effect.Effect<A, E, Calendar.Calendar>) =>
    body.pipe(
      Effect.provide(
        Calendar.layerOf(collector).pipe(
          Layer.provide(ResponseCache.layer({ secret, defer })),
          Layer.provide(Testing.layerLocator()),
          Layer.provide(KVS.layerMemory)
        )
      )
    )
  const msOf = (events: ReadonlyArray<CallEvents.Event>) => events.map((e) => `${e.source}:${e.kind}:${e.outcome}:${e.ms ?? "-"}`)

  it.effect("a miss waited for its own fetch, retries and all; a store hit asked no one and has no time", () =>
    Effect.gen(function*() {
      const { slow } = yield* slowFake
      const [cold, warm] = yield* cached(slow, Effect.all([timed(collected(call), COLD), timed(collected(call), [])]))
      assert.deepStrictEqual(msOf(cold.events), ["fake-register:municipality:miss:0", "fake:address:miss:1200", "fake:schedule:miss:3000"])
      assert.deepStrictEqual(msOf(warm.events), ["fake-register:municipality:hit:-", "fake:address:hit:-", "fake:schedule:hit:-"])
    }))

  it.effect("a request that shared another's fetch waited only for the rest of it, give or take one look (10 ms)", () =>
    Effect.gen(function*() {
      const { slow } = yield* slowFake
      const [leader, waiter] = yield* cached(
        slow,
        Effect.gen(function*() {
          const leader = yield* Effect.forkChild(collected(call))
          // The leader's address answers at 1.2 s and its window (3 s) starts then; two seconds in, it has 2.2 s to go.
          yield* jump(leader, 1200)
          yield* until(sleeping(3000), "the leader's window to begin")
          // The leader's address is stored before the waiter asks, so the waiter's address is a hit.
          yield* written
          yield* TestClock.adjust("800 millis")
          // The waiter has joined once it looks for the first time (every 10 ms); then the leader's 2.2 s pass, and
          // one more look if the waiter has not seen the answer yet.
          const waiter = yield* Effect.forkChild(collected(call))
          yield* until(sleeping(10), "the waiter's first look")
          yield* jump(waiter, 2200)
          yield* jump(waiter, 10)
          yield* until(() => waiter.pollUnsafe() !== undefined, "the waiter to end")
          return [yield* Fiber.join(leader), yield* Fiber.join(waiter)] as const
        })
      )
      assert.deepStrictEqual(msOf(leader.events), ["fake-register:municipality:miss:0", "fake:address:miss:1200", "fake:schedule:miss:3000"])
      assert.deepStrictEqual(msOf(waiter.events).slice(0, 2), ["fake-register:municipality:hit:-", "fake:address:hit:-"])
      const [, , window] = waiter.events
      assert.strictEqual(window?.outcome, "shared")
      assert.isAtLeast(window?.ms ?? -1, 2200)
      assert.isAtMost(window?.ms ?? Infinity, 2210)
    }))

  it.effect("a stale entry standing in waited until the fetch failed; an outage with nothing to stand in, the same", () =>
    Effect.gen(function*() {
      const { fake, slow } = yield* slowFake
      const [stale, failed] = yield* cached(
        slow,
        Effect.gen(function*() {
          yield* timed(collected(call), COLD)
          yield* fake.setDown(true)
          yield* TestClock.adjust("1 day")
          // The address is a hit; the window waits 3 s, then fails.
          const stale = yield* timed(collected(call), [3000])
          yield* TestClock.adjust("8 days")
          return [stale, yield* timed(collected(call), [3000])] as const
        })
      )
      assert.deepStrictEqual(msOf(stale.events).slice(1), ["fake:address:hit:-", "fake:schedule:stale:3000"])
      assert.deepStrictEqual(msOf(failed.events).slice(1), ["fake:address:hit:-", "fake:schedule:fail:3000"])
    }))

  it.effect("a lookup that failed with no entry at all (down from the start) waited until it failed", () =>
    Effect.gen(function*() {
      const { fake, slow } = yield* slowFake
      yield* fake.setDown(true)
      const { events } = yield* cached(slow, timed(collected(call), [1200]))
      assert.deepStrictEqual(msOf(events), ["fake-register:municipality:miss:0", "fake:address:fail:1200"])
    }))

  it.effect("a range outside the cached window, sent to the collector unasked, waited for the collector, answered or down", () =>
    Effect.gen(function*() {
      const { fake, slow } = yield* slowFake
      const farOff = (waits: ReadonlyArray<number>) =>
        timed(
          collected(Effect.gen(function*() {
            const calendar = yield* Calendar.Calendar
            const home = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })
            return yield* calendar.on(home, PlainDate.PlainDate.make("2028-06-01"))
          })),
          waits
        )
      const [answered, down] = yield* cached(slow, Effect.gen(function*() {
        const answered = yield* farOff(COLD)
        yield* fake.setDown(true)
        // The address is a hit now; the far range still goes to the collector, which fails after 3 s.
        return [answered, yield* farOff([3000])] as const
      }))
      assert.include(msOf(answered.events), "fake:schedule:uncached:3000")
      assert.include(msOf(down.events), "fake:schedule:fail:3000")
    }))
})
