/**
 * `ResponseCache`'s `refreshAfter`: a schedule window that is used while it is getting old is answered as it is
 * and read again afterwards, so the next question does not wait. Off, a window is read again only once it expired.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as KVS from "effect/persistence/KeyValueStore"
import * as Redacted from "effect/Redacted"
import * as Ref from "effect/Ref"
import { TestClock } from "effect/testing"
import { Calendar, CallEvents, type Collector, PlainDate, ResponseCache, SealedStore, Testing } from "../src/index.ts"

const secret = Redacted.make(SealedStore.CacheSecret.make("a-test-secret-that-is-long-enough-1234"))
const start = "2026-12-14T08:00:00Z"
const REFRESH_AFTER = Duration.hours(6)

/** A cached calendar over a fake; deferred work queues until `drain` runs it, as `waitUntil` runs it after the answer. */
const setup = (options: { readonly refreshAfter?: Duration.Duration; readonly emptyScheduleFresh?: Duration.Duration } = {}) =>
  Effect.gen(function*() {
    yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(start)))
    const fake = yield* Testing.makeFake()
    const collector: Collector.WasteCollector = options.emptyScheduleFresh === undefined ? fake : { ...fake, emptyScheduleFresh: options.emptyScheduleFresh }
    const queued = yield* Ref.make<ReadonlyArray<Effect.Effect<void>>>([])
    const context = yield* Layer.build(
      Calendar.layerOf(collector).pipe(
        Layer.provide(ResponseCache.layer({
          secret,
          refreshAfter: options.refreshAfter,
          defer: (work) => Ref.update(queued, (all) => [...all, work])
        })),
        Layer.provide(Testing.layerLocator()),
        Layer.provide(KVS.layerMemory)
      )
    )
    const drain: Effect.Effect<void> = Effect.flatMap(Ref.getAndSet(queued, []), (work) =>
      Arr.isReadonlyArrayNonEmpty(work) ? Effect.andThen(Effect.forEach(work, (w) => w, { discard: true }), Effect.suspend(() => drain)) : Effect.void)
    const asked = Effect.map(fake.calls, (calls) => calls.schedules)
    const days = Effect.gen(function*() {
      const calendar = yield* Calendar.Calendar
      const home = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })
      const today = yield* PlainDate.today()
      return Arr.map(yield* calendar.pickups(home, { from: today, to: PlainDate.addDays(today, 60) }), (pickup) => pickup.date)
    }).pipe(Effect.provide(context))
    return { fake, asked, drain, days, queued: Ref.get(queued) }
  })

describe("refreshAfter", () => {
  it.effect("a window past it is answered at once and read again after the answer, so it never expires while asked about at least every 12 hours", () =>
    Effect.gen(function*() {
      const { asked, days, drain } = yield* setup({ refreshAfter: REFRESH_AFTER })
      yield* days
      yield* drain
      assert.strictEqual(yield* asked, 1)

      yield* TestClock.adjust("7 hours")
      const answer = yield* days
      assert.isAbove(answer.length, 0)
      assert.strictEqual(yield* asked, 1, "answered from the store: the collector is not asked before the answer")
      yield* drain
      assert.strictEqual(yield* asked, 2, "asked after it")

      // 18 hours after the first read: expired without the refresh, 11 hours old with it.
      yield* TestClock.adjust("11 hours")
      yield* days
      assert.strictEqual(yield* asked, 2, "answered from the refreshed window")
    }).pipe(Effect.scoped))

  it.effect("a window no older than it is left alone, and unset nothing is read ahead", () =>
    Effect.gen(function*() {
      const on = yield* setup({ refreshAfter: REFRESH_AFTER })
      yield* on.days
      yield* on.drain
      yield* TestClock.adjust("6 hours")
      yield* on.days
      assert.lengthOf(yield* on.queued, 0)

      const off = yield* setup()
      yield* off.days
      yield* off.drain
      yield* TestClock.adjust("11 hours")
      yield* off.days
      assert.lengthOf(yield* off.queued, 0)
    }).pipe(Effect.scoped))

  it.effect("however often an old window is asked about, the collector is asked once per pause at most", () =>
    Effect.gen(function*() {
      const pause = Duration.toSeconds(ResponseCache.REFRESH_PAUSE)
      // Seconds between questions: many inside one pause, one just short of it, exactly at it, and past it.
      const sequences: ReadonlyArray<ReadonlyArray<number>> = [
        [0, 0, 1, 10, 60, 120],
        [pause - 1, 1, pause - 1, 1],
        [pause, pause, 0, pause],
        [400, 30, 400, 270, 1]
      ]
      for (const gaps of sequences) {
        const { asked, days, drain, fake } = yield* setup({ refreshAfter: REFRESH_AFTER })
        yield* days
        yield* drain
        // Down, so no refresh renews the stored window: only the pause can hold the next one back.
        yield* fake.setDown(true)
        yield* TestClock.adjust("7 hours")
        yield* days
        yield* drain
        let sinceLast = 0
        let expected = 2
        for (const gap of gaps) {
          yield* TestClock.adjust(Duration.seconds(gap))
          sinceLast += gap
          yield* days
          yield* drain
          if (sinceLast >= pause) {
            expected += 1
            sinceLast = 0
          }
          assert.strictEqual(yield* asked, expected, JSON.stringify(gaps))
        }
      }
    }).pipe(Effect.scoped))

  it.effect("a refresh that fails changes nothing: the window is served until it expires, and tried again after the pause", () =>
    Effect.gen(function*() {
      const { asked, days, drain, fake } = yield* setup({ refreshAfter: REFRESH_AFTER })
      const before = yield* days
      yield* drain
      yield* fake.setDown(true)
      yield* TestClock.adjust("7 hours")
      assert.deepStrictEqual(yield* days, before)
      yield* drain
      assert.strictEqual(yield* asked, 2)
      assert.deepStrictEqual(yield* days, before, "the failure is not remembered")
      yield* drain
      assert.strictEqual(yield* asked, 2, "not asked again within the pause")
      yield* TestClock.adjust(Duration.sum(ResponseCache.REFRESH_PAUSE, Duration.seconds(1)))
      assert.deepStrictEqual(yield* days, before)
      yield* drain
      assert.strictEqual(yield* asked, 3, "asked again after it")
    }).pipe(Effect.scoped))

  it.effect("a doubtfully empty refresh never replaces the days it was to renew", () =>
    Effect.gen(function*() {
      const { asked, days, drain, fake } = yield* setup({ refreshAfter: REFRESH_AFTER, emptyScheduleFresh: Duration.minutes(5) })
      const before = yield* days
      yield* drain
      // The outage that looks like "no pickups" (Ximmio, 18 December 2026).
      yield* fake.setEntries(Arr.map(Testing.sampleEntries, (entry) => ({ ...entry, schedules: [] })))
      yield* TestClock.adjust("7 hours")
      yield* days
      yield* drain
      assert.strictEqual(yield* asked, 2)
      assert.deepStrictEqual(yield* days, before)
    }).pipe(Effect.scoped))

  it.effect("is no part of the call that set it off: that call is one hit, with no request", () =>
    Effect.gen(function*() {
      const { days, drain } = yield* setup({ refreshAfter: REFRESH_AFTER })
      yield* days
      yield* drain
      yield* TestClock.adjust("7 hours")
      const outcomes = yield* Ref.make<ReadonlyArray<string>>([])
      // Drained inside the call, the worst case: even then nothing of it is recorded.
      yield* CallEvents.collect(Effect.andThen(days, drain), (events) => Ref.set(outcomes, Arr.map(events, (e) => `${e.kind} ${e.outcome}`)))
      assert.deepStrictEqual(yield* Ref.get(outcomes), ["municipality hit", "address hit", "schedule hit"])
    }).pipe(Effect.scoped))
})
