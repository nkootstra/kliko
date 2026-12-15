/**
 * CallEvents: what one call asked of the cache, for its log line. Each lookup
 * is recorded once with its collector (or locator), kind and outcome, never
 * its key or address; and recording changes nothing the cache does.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as KVS from "effect/persistence/KeyValueStore"
import * as Redacted from "effect/Redacted"
import * as Ref from "effect/Ref"
import { TestClock } from "effect/testing"
import { Calendar, CallEvents, type Collector, CollectorUnavailable, PlainDate, ResponseCache, SealedStore, Testing } from "../src/index.ts"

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

  it.effect("never records a key, postcode, number or address id", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T08:00:00Z")
      const fake = yield* Testing.makeFake()
      const { events } = yield* cached(fake, collected(call))
      const text = JSON.stringify(events)
      assert.notInclude(text, "0000ZZ")
      assert.notInclude(text, "1000000001", "the fake's address id")
      assert.notInclude(text, "Teststraat")
      assert.deepStrictEqual(events.map((e) => Object.keys(e).sort()), events.map(() => ["kind", "outcome", "source"]))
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
        schedules: () => Effect.fail(new CollectorUnavailable({ collector: fake.name, transient: false, detail: "rejected" }))
      }
      const { events } = yield* cached(refusing, collected(call))
      assert.deepStrictEqual(outcomes(events).slice(1), ["fake:address:miss", "fake:schedule:fail"])
    }))
})
