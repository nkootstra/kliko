/**
 * `ResponseCache`'s `refreshAfter`: a schedule window that is used while it is getting old is answered as it is
 * and read again afterwards, so the next question does not wait. Off, a window is read again only once it expired.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as Option from "effect/Option"
import * as KVS from "effect/persistence/KeyValueStore"
import * as Redacted from "effect/Redacted"
import * as Ref from "effect/Ref"
import { TestClock } from "effect/testing"
import { Calendar, CallEvents, type Collector, PickupType, PlainDate, ResponseCache, SealedStore, Testing } from "../src/index.ts"

const secret = Redacted.make(SealedStore.CacheSecret.make("a-test-secret-that-is-long-enough-1234"))
const start = "2026-12-14T08:00:00Z"
const REFRESH_AFTER = Duration.hours(6)

/** A memory store that takes the first write under each key and ignores the rest. */
const lagging: Layer.Layer<KVS.KeyValueStore> = Layer.effect(
  KVS.KeyValueStore,
  Effect.map(Effect.service(KVS.KeyValueStore), (inner) =>
    KVS.KeyValueStore.of({
      ...inner,
      set: (key, value) => Effect.flatMap(inner.has(key), (held) => held ? Effect.void : inner.set(key, value))
    }))
).pipe(Layer.provide(KVS.layerMemory))

/**
 * A cached calendar over a fake; deferred work queues until `drain` runs it, as `waitUntil` runs it after the answer.
 * `lagging`: the store keeps showing the first value written under a key, as KV can for a while after a write.
 */
const setup = (
  options: { readonly refreshAfter?: Duration.Duration; readonly emptyScheduleFresh?: Duration.Duration; readonly lagging?: boolean } = {}
) =>
  Effect.gen(function*() {
    yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(start)))
    const fake = yield* Testing.makeFake()
    // Each window read counts one request for the current call, as `Upstream.send` does.
    const counted: Collector.WasteCollector = { ...fake, schedules: (query) => Effect.andThen(CallEvents.attempt("ok"), fake.schedules(query)) }
    const collector: Collector.WasteCollector = options.emptyScheduleFresh === undefined ? counted : { ...counted, emptyScheduleFresh: options.emptyScheduleFresh }
    const queued = yield* Ref.make<ReadonlyArray<Effect.Effect<void>>>([])
    const context = yield* Layer.build(
      Calendar.layerOf(collector).pipe(
        Layer.provide(ResponseCache.layer({
          secret,
          refreshAfter: options.refreshAfter,
          defer: (work) => Ref.update(queued, (all) => [...all, work])
        })),
        Layer.provide(Testing.layerLocator()),
        Layer.provide(options.lagging === true ? lagging : KVS.layerMemory)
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

  it.effect("however often an old window is asked about, a refresh that succeeds is repeated once per pause at most", () =>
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
        // Each refresh succeeds and is written, but the store keeps showing the old window, as KV can for a while:
        // only the pause holds the next refresh back.
        const { asked, days, drain } = yield* setup({ refreshAfter: REFRESH_AFTER, lagging: true })
        yield* days
        yield* drain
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

  it.effect("a refresh that fails changes nothing, and is not tried again for an hour: the window is served until it expires", () =>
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
      assert.strictEqual(yield* asked, 2, "not asked again at once")
      yield* TestClock.adjust(Duration.sum(ResponseCache.REFRESH_PAUSE, Duration.seconds(1)))
      assert.deepStrictEqual(yield* days, before)
      yield* drain
      assert.strictEqual(yield* asked, 2, "nor after the pause a success would wait")
      yield* TestClock.adjust(Duration.subtract(ResponseCache.REFRESH_PAUSE_UNSTORED, Duration.sum(ResponseCache.REFRESH_PAUSE, Duration.seconds(2))))
      yield* days
      yield* drain
      assert.strictEqual(yield* asked, 2, "nor a second before the hour is up")
      yield* TestClock.adjust(Duration.seconds(2))
      assert.deepStrictEqual(yield* days, before)
      yield* drain
      assert.strictEqual(yield* asked, 3, "asked again once it is")
    }).pipe(Effect.scoped))

  it.effect("an empty refresh never replaces a window that still lists days ahead; after 12 hours the ordinary read decides", () =>
    Effect.gen(function*() {
      const { asked, days, drain, fake } = yield* setup({ refreshAfter: REFRESH_AFTER })
      const before = yield* days
      yield* drain
      assert.isAbove(before.length, 0)
      yield* fake.setEntries(Arr.map(Testing.sampleEntries, (entry) => ({ ...entry, schedules: [] })))
      yield* TestClock.adjust("7 hours")
      yield* days
      yield* drain
      assert.strictEqual(yield* asked, 2, "read again after the answer")
      yield* TestClock.adjust("4 hours")
      assert.deepStrictEqual(yield* days, before, "the stored window stays, fresh until its 12 hours are up")
      yield* TestClock.adjust("61 minutes")
      assert.deepStrictEqual(yield* days, [], "then the collector's answer stands, as without a refresh")
    }).pipe(Effect.scoped))

  describe("an empty refresh, judged by the stored window's days from today on", () => {
    /** The first home's calendar with only these paper days (`start` is 14 December 2026). */
    const only = (dates: ReadonlyArray<string>) =>
      Arr.map(Testing.sampleEntries, (entry, i) =>
        i === 0 ? { ...entry, schedules: [{ type: PickupType.Paper, dates: Arr.map(dates, (date) => PlainDate.PlainDate.make(date)) }] } : entry)
    const empty = Arr.map(Testing.sampleEntries, (entry) => ({ ...entry, schedules: [] }))

    /**
     * Collector reads once the first window's 12 hours are up: 2 when the refresh at 7 hours replaced it (the
     * refreshed window is young), 3 when it kept it (expired, so the ordinary read asks).
     */
    const readsAfterTwelveHours = (dates: ReadonlyArray<string>) =>
      Effect.gen(function*() {
        const { asked, days, drain, fake } = yield* setup({ refreshAfter: REFRESH_AFTER })
        yield* fake.setEntries(only(dates))
        yield* days
        yield* drain
        yield* fake.setEntries(empty)
        yield* TestClock.adjust("7 hours")
        yield* days
        yield* drain
        assert.strictEqual(yield* asked, 2, "read again after the answer")
        yield* TestClock.adjust("6 hours")
        yield* days
        yield* drain
        return yield* asked
      })

    it.effect("replaces a window whose last day was yesterday: a calendar that ran out is not kept over the collector's answer", () =>
      Effect.gen(function*() {
        assert.strictEqual(yield* readsAfterTwelveHours(["2026-12-02", "2026-12-13"]), 2, "the empty refresh was stored")
      }).pipe(Effect.scoped))

    it.effect("keeps a window whose last pickup is today", () =>
      Effect.gen(function*() {
        assert.strictEqual(yield* readsAfterTwelveHours(["2026-12-02", "2026-12-14"]), 3, "the stored window was kept, so it expired")
      }).pipe(Effect.scoped))
  })

  it.effect("a refresh whose answer is not stored is not tried again for an hour either", () =>
    Effect.gen(function*() {
      const { asked, days, drain, fake } = yield* setup({ refreshAfter: REFRESH_AFTER })
      yield* days
      yield* drain
      yield* fake.setEntries(Arr.map(Testing.sampleEntries, (entry) => ({ ...entry, schedules: [] })))
      yield* TestClock.adjust("361 minutes")
      yield* days
      yield* drain
      assert.strictEqual(yield* asked, 2)
      for (let minutes = 6; minutes < 60; minutes += 6) {
        yield* TestClock.adjust("6 minutes")
        yield* days
        yield* drain
      }
      assert.strictEqual(yield* asked, 2, "not every pause, while the stored window stays fresh")
      yield* TestClock.adjust("7 minutes")
      yield* days
      yield* drain
      assert.strictEqual(yield* asked, 3, "once the hour is up")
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
      const { asked, days, drain } = yield* setup({ refreshAfter: REFRESH_AFTER })
      yield* days
      yield* drain
      yield* TestClock.adjust("7 hours")
      const outcomes = yield* Ref.make<ReadonlyArray<string>>([])
      const requests = yield* Ref.make(-1)
      // Drained inside the call, the worst case: even then nothing of it is recorded.
      yield* CallEvents.collect(Effect.andThen(days, drain), (events, _exit, attempts) =>
        Effect.andThen(Ref.set(outcomes, Arr.map(events, (e) => `${e.kind} ${e.outcome}`)), Ref.set(requests, CallEvents.total(attempts))))
      assert.strictEqual(yield* asked, 2, "the refresh did read the window")
      assert.deepStrictEqual(yield* Ref.get(outcomes), ["municipality hit", "address hit", "schedule hit"])
      assert.strictEqual(yield* Ref.get(requests), 0, "its request is not counted for this call")
    }).pipe(Effect.scoped))

  it.effect("a refresh that joins a miss in flight says the window was refreshed: the miss stored its answer", () =>
    Effect.gen(function*() {
      const lines: Array<string> = []
      const logger = Logger.layer([Logger.make((options) => lines.push(String(Arr.ensure(options.message)[0])))])
      yield* Effect.gen(function*() {
        // 22:00 on 30 December in Amsterdam: the window read now ends on 31 December 2027.
        yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-30T21:00:00Z")))
        const fake = yield* Testing.makeFake()
        // While `gate` holds a pair, a window read says it arrived and waits to be let through.
        const gate = yield* Ref.make(Option.none<{ readonly arrived: Deferred.Deferred<void>; readonly open: Deferred.Deferred<void> }>())
        const held: Collector.WasteCollector = {
          ...fake,
          schedules: (query) =>
            Effect.andThen(
              Effect.flatMap(Ref.get(gate), Option.match({
                onNone: () => Effect.void,
                onSome: ({ arrived, open }) => Effect.andThen(Deferred.succeed(arrived, undefined), Deferred.await(open))
              })),
              fake.schedules(query)
            )
        }
        const queued = yield* Ref.make<ReadonlyArray<Effect.Effect<void>>>([])
        const context = yield* Layer.build(
          Calendar.layerOf(held).pipe(
            Layer.provide(ResponseCache.layer({ secret, refreshAfter: REFRESH_AFTER, defer: (work) => Ref.update(queued, (all) => [...all, work]) })),
            Layer.provide(Testing.layerLocator()),
            Layer.provide(KVS.layerMemory)
          )
        )
        const drain: Effect.Effect<void> = Effect.flatMap(Ref.getAndSet(queued, []), (work) =>
          Arr.isReadonlyArrayNonEmpty(work) ? Effect.andThen(Effect.forEach(work, (w) => w, { discard: true }), Effect.suspend(() => drain)) : Effect.void)
        const ahead = (days: number) =>
          Effect.gen(function*() {
            const calendar = yield* Calendar.Calendar
            const home = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })
            const today = yield* PlainDate.today()
            return Arr.map(yield* calendar.pickups(home, { from: today, to: PlainDate.addDays(today, days) }), (pickup) => pickup.date)
          }).pipe(Effect.provide(context))
        yield* ahead(60)
        yield* drain

        // 06:00 on 31 December: the stored window is 8 hours old and still fresh, but ends a day short of a question
        // a year and a day ahead, which misses. While that miss is held at the collector, a question that the window
        // covers is a hit and sets off a refresh, which joins the miss. The collector now answers empty.
        yield* fake.setEntries(Arr.map(Testing.sampleEntries, (entry) => ({ ...entry, schedules: [] })))
        yield* TestClock.adjust("8 hours")
        const arrived = yield* Deferred.make<void>()
        const open = yield* Deferred.make<void>()
        yield* Ref.set(gate, Option.some({ arrived, open }))
        const miss = yield* Effect.forkChild(ahead(366))
        yield* Deferred.await(arrived)
        assert.isAbove((yield* ahead(60)).length, 0, "answered from the stored window")
        const refresh = yield* Effect.forkChild(drain)
        yield* Effect.yieldNow
        yield* Deferred.succeed(open, undefined)
        yield* TestClock.adjust("1 second")
        assert.deepStrictEqual(yield* Fiber.join(miss), [])
        yield* Fiber.join(refresh)
        yield* drain
        assert.strictEqual((yield* fake.calls).schedules, 2, "one read for both")

        yield* Ref.set(gate, Option.none())
        yield* TestClock.adjust("1 minute")
        assert.deepStrictEqual(yield* ahead(60), [], "the miss stored the collector's empty answer")
        assert.strictEqual((yield* fake.calls).schedules, 2)
      }).pipe(Effect.provide(logger))
      const refreshLines = lines.filter((line) => line.includes("refresh"))
      assert.deepStrictEqual(refreshLines, ["ResponseCache: refreshed ahead"])
    }).pipe(Effect.scoped))
})
