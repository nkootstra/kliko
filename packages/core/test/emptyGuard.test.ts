/**
 * An empty calendar after a stored one that still lists days ahead: an outage can look like that (Ximmio, 18 December
 * 2026: every Meerlanden home came back empty for about four minutes). The stored window is kept for
 * `ResponseCache.EMPTY_CONFIRM`, with no request in that time, and the empty answer is believed only when the first
 * read after it is empty again. Runs the Calendar over the fake collector through the real cache, "now" from TestClock.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as KVS from "effect/persistence/KeyValueStore"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import * as Ref from "effect/Ref"
import { TestClock } from "effect/testing"
import { Calendar, CallEvents, type Collector, PickupType, PlainDate, ResponseCache, SealedStore, Testing } from "../src/index.ts"

const secret = Redacted.make(SealedStore.CacheSecret.make("a-test-secret-that-is-long-enough-1234"))
const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))
/** Real time for promises to settle, while TestClock stands still. */
const tick = Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))
const SAMPLE_DAYS = ["2026-12-11", "2026-12-16", "2026-12-21"]
const home = Testing.testAddress("1000000001", "1", null, null)
const nothing: ReadonlyArray<Testing.FakeEntry> = [{ address: home, schedules: [] }]
const dated = (...dates: ReadonlyArray<string>): ReadonlyArray<Testing.FakeEntry> => [{
  address: home,
  schedules: [{ type: PickupType.Grey, dates: Arr.map(dates, (d) => PlainDate.PlainDate.make(d)) }]
}]

/** A memory store whose writes fail while `failing` is on. */
const failingWrites = (failing: Ref.Ref<boolean>): Layer.Layer<KVS.KeyValueStore> =>
  Layer.effect(
    KVS.KeyValueStore,
    Effect.map(Effect.service(KVS.KeyValueStore), (inner) =>
      KVS.KeyValueStore.of({
        ...inner,
        set: (key, value) =>
          Effect.flatMap(Ref.get(failing), (on) =>
            on ? Effect.fail(new KVS.KeyValueStoreError({ method: "set", key, message: "KV unavailable" })) : inner.set(key, value))
      }))
  ).pipe(Layer.provide(KVS.layerMemory))

/**
 * A cached calendar over a fake. `hold` swaps in a closed gate that every window read waits on until `open`, so two
 * questions can share one read. `emptyScheduleFresh` makes the collector doubt its own empty answers, as Ximmio does.
 */
const setup = (
  options: {
    readonly entries?: ReadonlyArray<Testing.FakeEntry>
    readonly emptyScheduleFresh?: Duration.Duration
    readonly deferred?: boolean
    /** While on, every store write fails (a KV outage or a spent write quota). */
    readonly writesFail?: Ref.Ref<boolean>
  } = {}
) =>
  Effect.gen(function*() {
    const fake = yield* Testing.makeFake({ entries: options.entries ?? dated(...SAMPLE_DAYS) })
    const open = yield* Deferred.make<void>()
    yield* Deferred.succeed(open, undefined)
    const gate = yield* Ref.make(open)
    const collector: Collector.WasteCollector = {
      ...fake,
      schedules: (query) => Effect.andThen(Effect.flatMap(Ref.get(gate), Deferred.await), fake.schedules(query)),
      ...(options.emptyScheduleFresh === undefined ? {} : { emptyScheduleFresh: options.emptyScheduleFresh })
    }
    const outcomes = yield* Ref.make<ReadonlyArray<string>>([])
    // `deferred`: writes queue until `drainNewestFirst` runs them, as `waitUntil` runs them after the answer.
    const queued = yield* Ref.make<ReadonlyArray<Effect.Effect<void>>>([])
    const context = yield* Layer.build(
      Calendar.layerOf(collector).pipe(
        Layer.provide(ResponseCache.layer(
          options.deferred === true ? { secret, defer: (work) => Ref.update(queued, (all) => [...all, work]) } : { secret }
        )),
        Layer.provide(Testing.layerLocator()),
        Layer.provide(options.writesFail === undefined ? KVS.layerMemory : failingWrites(options.writesFail))
      )
    )
    /** The home's pickup days from today for 60 days; each call's schedule lookup outcome is kept in `outcomes`. */
    const days = CallEvents.collect(
      Effect.gen(function*() {
        const calendar = yield* Calendar.Calendar
        const located = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })
        const today = yield* PlainDate.today()
        return Arr.map(yield* calendar.pickups(located, { from: today, to: PlainDate.addDays(today, 60) }), (pickup) => pickup.date)
      }),
      (events) => Ref.update(outcomes, (all) => [...all, ...Arr.map(Arr.filter(events, (e) => e.kind === "schedule"), (e) => e.outcome)])
    ).pipe(Effect.provide(context))
    const asked = Effect.map(fake.calls, (calls) => calls.schedules)
    const hold = Effect.flatMap(Deferred.make<void>(), (closed) => Effect.as(Ref.set(gate, closed), Deferred.succeed(closed, undefined)))
    const drainNewestFirst = Effect.flatMap(Ref.getAndSet(queued, []), (work) => Effect.forEach(Arr.reverse(work), (w) => w, { discard: true }))
    return { fake, asked, days, hold, drainNewestFirst, outcomes: Ref.get(outcomes) }
  })

describe("an empty calendar after a stored one with days ahead", () => {
  it.effect("is not believed at once: the stored days stay for an hour with no request, and the read after it decides", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T08:00:00Z")
      const { asked, days, fake, outcomes } = yield* setup()
      assert.deepStrictEqual(yield* days, SAMPLE_DAYS)

      yield* TestClock.adjust("13 hours")
      yield* fake.setEntries(nothing)
      assert.deepStrictEqual(yield* days, SAMPLE_DAYS, "the stored days, not 'no pickups'")
      assert.strictEqual(yield* asked, 2)

      yield* TestClock.adjust("59 minutes")
      assert.deepStrictEqual(yield* days, SAMPLE_DAYS)
      assert.strictEqual(yield* asked, 2, "no request while the stored days are kept")

      yield* TestClock.adjust("1 minute")
      assert.deepStrictEqual(yield* days, [], "the same empty answer an hour later is believed")
      assert.strictEqual(yield* asked, 3, "one extra request for the whole episode")

      yield* TestClock.adjust("11 hours")
      assert.deepStrictEqual(yield* days, [])
      assert.strictEqual(yield* asked, 3, "then kept 12 hours, as any window")
      assert.deepStrictEqual(yield* outcomes, ["miss", "stale", "hit", "miss", "hit"], "kept: stale (instead of the empty answer); within the hour: a store hit")
    }).pipe(Effect.scoped))

  it.effect("gives way to the collector's days as soon as it answers with them, and a later empty answer is doubted afresh", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T08:00:00Z")
      const { asked, days, fake } = yield* setup()
      yield* days
      yield* TestClock.adjust("13 hours")
      yield* fake.setEntries(nothing)
      yield* days
      yield* fake.setEntries(dated("2026-12-15", "2026-12-29"))
      yield* TestClock.adjust("61 minutes")
      assert.deepStrictEqual(yield* days, ["2026-12-15", "2026-12-29"])
      assert.strictEqual(yield* asked, 3)

      yield* TestClock.adjust("13 hours")
      yield* fake.setEntries(nothing)
      assert.deepStrictEqual(yield* days, ["2026-12-15", "2026-12-29"], "the new window is kept in its turn")
      assert.strictEqual(yield* asked, 4)
    }).pipe(Effect.scoped))

  it.effect("an outage while the days are kept serves them stale, as before; the empty answer then still needs its read after the hour", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T08:00:00Z")
      const { asked, days, fake } = yield* setup()
      yield* days
      yield* TestClock.adjust("13 hours")
      yield* fake.setEntries(nothing)
      yield* days
      yield* fake.setDown(true)
      yield* TestClock.adjust("2 hours")
      assert.deepStrictEqual(yield* days, SAMPLE_DAYS, "stale in the outage")
      yield* fake.setDown(false)
      assert.deepStrictEqual(yield* days, [], "empty again, more than an hour after the first: believed")
      assert.strictEqual(yield* asked, 4)
    }).pipe(Effect.scoped))

  it.effect("two questions that share one empty read both get the stored days, from one request", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T08:00:00Z")
      const { asked, days, fake, hold } = yield* setup()
      yield* days
      yield* TestClock.adjust("13 hours")
      yield* fake.setEntries(nothing)
      const open = yield* hold
      const first = yield* Effect.forkChild(days)
      const second = yield* Effect.forkChild(days)
      // The store's crypto settles on real promises: real time passes for both to reach the shared read.
      yield* Effect.forEach(Arr.range(1, 20), () => tick, { discard: true })
      assert.strictEqual(yield* asked, 1, "the read waits at the gate")
      yield* open
      const settle: Effect.Effect<void> = Effect.gen(function*() {
        yield* tick
        if (first.pollUnsafe() !== undefined && second.pollUnsafe() !== undefined) return
        yield* TestClock.adjust("10 millis")
        return yield* settle
      })
      yield* settle
      assert.deepStrictEqual(yield* Fiber.join(first), SAMPLE_DAYS)
      assert.deepStrictEqual(yield* Fiber.join(second), SAMPLE_DAYS)
      assert.strictEqual(yield* asked, 2, "one read, shared")
    }).pipe(Effect.scoped))

  it.effect("the mark of a first empty answer never writes over a window another request stored meanwhile", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T08:00:00Z")
      const { asked, days, drainNewestFirst, fake } = yield* setup({ deferred: true })
      yield* days
      yield* drainNewestFirst
      yield* TestClock.adjust("13 hours")
      yield* fake.setEntries(nothing)
      assert.deepStrictEqual(yield* days, SAMPLE_DAYS, "kept; its mark is still queued")
      // Another request (elsewhere, before the mark landed) reads the collector's new days, and its write lands first.
      yield* fake.setEntries(dated("2026-12-15", "2026-12-29"))
      assert.deepStrictEqual(yield* days, ["2026-12-15", "2026-12-29"])
      yield* drainNewestFirst
      yield* TestClock.adjust("1 minute")
      yield* fake.setEntries(nothing)
      assert.deepStrictEqual(yield* days, ["2026-12-15", "2026-12-29"], "the new window, fresh, not the old one under a mark")
      assert.strictEqual(yield* asked, 3)
    }).pipe(Effect.scoped))

  it.effect("while the mark cannot be written, each question asks again and keeps the days, until the window is too old to keep", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T08:00:00Z")
      const writesFail = yield* Ref.make(false)
      const { asked, days, fake } = yield* setup({ writesFail })
      yield* days
      yield* Ref.set(writesFail, true)
      yield* TestClock.adjust("13 hours")
      yield* fake.setEntries(nothing)
      assert.deepStrictEqual(yield* days, SAMPLE_DAYS)
      yield* TestClock.adjust("1 minute")
      assert.deepStrictEqual(yield* days, SAMPLE_DAYS, "no mark stored: doubted again")
      assert.strictEqual(yield* asked, 3, "one read per question, as in an outage")
      // Past the 21st nothing is ahead, and the window is past 12 hours and 7 days: the empty answer stands.
      yield* at("2026-12-22T08:00:00Z")
      assert.deepStrictEqual(yield* days, [])
    }).pipe(Effect.scoped))

  it.effect("a window too old to serve in an outage (past 12 hours and 7 days) is not kept: the empty answer is believed", () =>
    Effect.gen(function*() {
      yield* at("2026-12-01T08:00:00Z")
      const { asked, days, fake } = yield* setup({ entries: dated("2026-12-02", "2026-12-30") })
      yield* days
      yield* TestClock.adjust(Duration.sum(Duration.days(7), Duration.hours(13)))
      yield* fake.setEntries(nothing)
      assert.deepStrictEqual(yield* days, [])
      assert.strictEqual(yield* asked, 2)
    }).pipe(Effect.scoped))
})

describe("unchanged: the empty answer is believed at once", () => {
  it.effect("on a first lookup, with nothing stored", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T08:00:00Z")
      const { asked, days } = yield* setup({ entries: nothing })
      assert.deepStrictEqual(yield* days, [])
      assert.strictEqual(yield* asked, 1)
    }).pipe(Effect.scoped))

  it.effect("when the stored window lists no day from today on (a calendar that ran to 31 December, read on 1 January)", () =>
    Effect.gen(function*() {
      yield* at("2026-12-31T07:00:00Z")
      const { asked, days, fake, outcomes } = yield* setup({ entries: dated("2026-12-17", "2026-12-31") })
      assert.deepStrictEqual(yield* days, ["2026-12-31"])
      yield* at("2027-01-01T08:00:00Z")
      yield* fake.setEntries(nothing)
      assert.deepStrictEqual(yield* days, [], "nothing ahead to keep: the new year's empty answer stands")
      yield* TestClock.adjust("1 minute")
      yield* days
      assert.strictEqual(yield* asked, 2)
      assert.deepStrictEqual(yield* outcomes, ["miss", "miss", "hit"], "stored at once, not kept")
    }).pipe(Effect.scoped))
})

describe("over New Year", () => {
  it.effect("a pickup on 31 December itself is a day ahead on 31 December: an empty answer that evening is doubted", () =>
    Effect.gen(function*() {
      yield* at("2026-12-30T07:00:00Z")
      const { asked, days, fake } = yield* setup({ entries: dated("2026-12-17", "2026-12-31") })
      yield* days
      yield* at("2026-12-31T20:00:00Z")
      yield* fake.setEntries(nothing)
      assert.deepStrictEqual(yield* days, ["2026-12-31"])
      assert.strictEqual(yield* asked, 2)
    }).pipe(Effect.scoped))

  it.effect("last year's window that lists January days is kept over an empty answer on 1 January, for the hour", () =>
    Effect.gen(function*() {
      yield* at("2026-12-31T07:00:00Z")
      const { asked, days, fake } = yield* setup({ entries: dated("2026-12-17", "2027-01-05") })
      yield* days
      yield* at("2027-01-01T08:00:00Z")
      yield* fake.setEntries(nothing)
      assert.deepStrictEqual(yield* days, ["2027-01-05"])
      yield* TestClock.adjust("1 hour")
      assert.deepStrictEqual(yield* days, [])
      assert.strictEqual(yield* asked, 3)
    }).pipe(Effect.scoped))
})

describe("a mark set before New Year's midnight", () => {
  it.effect("does not spare the read after it: the new year's days are shown; an empty answer is still kept until the hour is up", () =>
    Effect.gen(function*() {
      yield* at("2026-12-30T08:00:00Z")
      const { asked, days, fake } = yield* setup({ entries: dated("2026-12-31", "2027-01-07") })
      yield* days
      // 23:30 in Amsterdam on 31 December.
      yield* at("2026-12-31T22:30:00Z")
      yield* fake.setEntries(nothing)
      assert.deepStrictEqual(yield* days, ["2026-12-31", "2027-01-07"])
      // 00:10 on 1 January: read again, however young the mark.
      yield* at("2026-12-31T23:10:00Z")
      assert.deepStrictEqual(yield* days, ["2027-01-07"], "still empty, 40 minutes after the first: kept")
      assert.strictEqual(yield* asked, 3)
      yield* fake.setEntries(dated("2027-01-07", "2027-01-21"))
      yield* TestClock.adjust("1 minute")
      assert.deepStrictEqual(yield* days, ["2027-01-07", "2027-01-21"])
      assert.strictEqual(yield* asked, 4)
    }).pipe(Effect.scoped))

  it.effect("empty again an hour after the first empty answer, across midnight: believed", () =>
    Effect.gen(function*() {
      yield* at("2026-12-30T08:00:00Z")
      const { asked, days, fake } = yield* setup({ entries: dated("2026-12-31", "2027-01-07") })
      yield* days
      yield* at("2026-12-31T22:30:00Z")
      yield* fake.setEntries(nothing)
      yield* days
      yield* at("2026-12-31T23:30:00Z")
      assert.deepStrictEqual(yield* days, [])
      assert.strictEqual(yield* asked, 3)
    }).pipe(Effect.scoped))
})

describe("a collector whose empty answer can be an outage (emptyScheduleFresh, Ximmio)", () => {
  const brief = Duration.minutes(5)

  it.effect("keeps the stored days for the hour too; once believed, the empty window still lives five minutes and is never served stale", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T08:00:00Z")
      const { asked, days, fake } = yield* setup({ emptyScheduleFresh: brief })
      yield* days
      yield* TestClock.adjust("13 hours")
      yield* fake.setEntries(nothing)
      assert.deepStrictEqual(yield* days, SAMPLE_DAYS, "18 December's four minutes would not have reached the resident")
      yield* TestClock.adjust("1 hour")
      assert.deepStrictEqual(yield* days, [])
      yield* TestClock.adjust("4 minutes")
      yield* days
      assert.strictEqual(yield* asked, 3, "five minutes fresh")
      yield* fake.setDown(true)
      yield* TestClock.adjust("2 minutes")
      assert.strictEqual((yield* Effect.flip(days))._tag, "CollectorUnavailable", "never 'no pickups' from a stale empty window")
    }).pipe(Effect.scoped))

  it.effect("a first lookup that comes back empty is answered empty, five minutes, as before", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T08:00:00Z")
      const { asked, days } = yield* setup({ entries: nothing, emptyScheduleFresh: brief })
      assert.deepStrictEqual(yield* days, [])
      yield* TestClock.adjust("6 minutes")
      yield* days
      assert.strictEqual(yield* asked, 2)
    }).pipe(Effect.scoped))
})

/**
 * A cached Calendar over `collectors` on `store` (one isolate: its own cache and in-flight reads), and how to ask it
 * about 0000ZZ 1. `outcomes` holds each call's schedule lookup outcomes, by collector.
 */
const isolate = (store: KVS.KeyValueStore, ...collectors: [Collector.WasteCollector, ...Array<Collector.WasteCollector>]) =>
  Effect.gen(function*() {
    const outcomes = yield* Ref.make<ReadonlyArray<string>>([])
    const context = yield* Layer.build(
      Calendar.layerOf(...collectors).pipe(
        Layer.provide(ResponseCache.layer({ secret })),
        Layer.provide(Testing.layerLocator()),
        Layer.provide(Layer.succeed(KVS.KeyValueStore, store))
      )
    )
    const run = <A, E>(f: (calendar: Calendar.Calendar["Service"], located: Calendar.Located) => Effect.Effect<A, E>) =>
      CallEvents.collect(
        Effect.flatMap(Effect.service(Calendar.Calendar), (calendar) =>
          Effect.flatMap(calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 }), (located) => f(calendar, located))),
        (events) =>
          Ref.update(outcomes, (all) => [...all, ...Arr.map(Arr.filter(events, (e) => e.kind === "schedule"), (e) => `${e.source} ${e.outcome}`)])
      ).pipe(Effect.provide(context))
    /** Each pickup in the range as "date TYPE". */
    const shown = (from: string, to: string) =>
      run((calendar, located) =>
        Effect.map(calendar.pickups(located, { from: PlainDate.PlainDate.make(from), to: PlainDate.PlainDate.make(to) }), (all) =>
          Arr.map(all, (p) => `${p.date} ${PickupType.key(p.type)}`)))
    /** The days from today for 14 days, and the reasons of what Kliko cannot date. */
    const answered = run((calendar, located) =>
      Effect.gen(function*() {
        const today = yield* PlainDate.today()
        const answer = yield* calendar.answer(located, { from: today, to: PlainDate.addDays(today, 14) })
        return { days: Arr.map(answer.pickups, (p) => String(p.date)), unknown: Arr.map(answer.unresolved, (u) => u.reason) }
      }))
    /** The pickup days from today for 60 days (one schedule lookup). */
    const days = run((calendar, located) =>
      Effect.flatMap(PlainDate.today(), (today) =>
        Effect.map(calendar.pickups(located, { from: today, to: PlainDate.addDays(today, 60) }), (all) => Arr.map(all, (p) => String(p.date)))))
    return { run, shown, answered, days, outcomes: Ref.get(outcomes) }
  })

const memory = Effect.provide(Effect.service(KVS.KeyValueStore), KVS.layerMemory)
const muni = Testing.testMunicipality
const d = (date: string) => PlainDate.PlainDate.make(date)

describe("a kept window across a dated switch", () => {
  it.effect("never shows the old collector's days after its last day; the new collector answers from its first", () =>
    Effect.gen(function*() {
      // The old collector collects through Sunday 3 January (grey on Sundays, published on past it); the new one, paper
      // on Mondays, from the 4th.
      const before = yield* Testing.makeFake({
        id: "old",
        name: "Old Collector",
        entries: [{ address: home, schedules: [{ type: PickupType.Grey, dates: Testing.every("2026-12-27", 7, "2027-06-27") }] }],
        coverage: { served: [muni], excluded: [], handovers: [{ municipality: muni, lastDay: d("2027-01-03"), to: "New Collector" }] }
      })
      const after = yield* Testing.makeFake({
        id: "new",
        name: "New Collector",
        entries: [{ address: home, schedules: [{ type: PickupType.Paper, dates: Testing.every("2026-12-07", 7, "2027-06-28") }] }],
        coverage: { served: [muni], excluded: [], starts: [{ municipality: muni, firstDay: d("2027-01-04") }] }
      })
      const { outcomes, shown } = yield* isolate(yield* memory, after, before)
      const JANUARY = ["2027-01-03 GREY", "2027-01-04 PAPER", "2027-01-11 PAPER", "2027-01-18 PAPER", "2027-01-25 PAPER"]
      yield* at("2027-01-01T10:00:00Z")
      assert.deepStrictEqual(yield* shown("2027-01-01", "2027-01-31"), JANUARY)

      yield* before.setEntries(nothing)
      yield* at("2027-01-02T00:00:00Z") // 14 hours on: the old collector answers empty
      assert.deepStrictEqual(yield* shown("2027-01-01", "2027-01-31"), JANUARY, "kept, and still cut at the old collector's last day")
      assert.include(yield* outcomes, "old stale")
      assert.strictEqual((yield* before.calls).schedules, 2)

      yield* at("2027-01-03T23:30:00Z") // 00:30 on 4 January in Amsterdam: only the new collector answers
      assert.deepStrictEqual(yield* shown("2027-01-04", "2027-01-31"), ["2027-01-04 PAPER", "2027-01-11 PAPER", "2027-01-18 PAPER", "2027-01-25 PAPER"])
      assert.strictEqual((yield* before.calls).schedules, 2, "the old collector is not asked after its last day")
    }).pipe(Effect.scoped))
})

describe("a kept window at a collector that keeps no history across New Year (emptyInJanuary)", () => {
  const keeping = (dates: ReadonlyArray<string>) =>
    Effect.gen(function*() {
      const fake = yield* Testing.makeFake({ entries: dated(...dates) })
      return { fake, ...(yield* isolate(yield* memory, { ...fake, emptyInJanuary: true })) }
    })

  it.effect("December's window with a January day is kept for the hour: the day shows, never empty_in_january; then empty_in_january", () =>
    Effect.gen(function*() {
      yield* at("2026-12-31T07:00:00Z")
      const { answered, fake } = yield* keeping(["2026-12-17", "2027-01-05"])
      yield* answered
      yield* at("2027-01-01T08:00:00Z")
      yield* fake.setEntries(nothing)
      assert.deepStrictEqual(yield* answered, { days: ["2027-01-05"], unknown: [] })
      yield* TestClock.adjust("61 minutes")
      assert.deepStrictEqual(yield* answered, { days: [], unknown: ["empty_in_january"] })
    }).pipe(Effect.scoped))

  it.effect("December's window that ended on 31 December is not kept: empty_in_january at once", () =>
    Effect.gen(function*() {
      yield* at("2026-12-31T07:00:00Z")
      const { answered, fake, outcomes } = yield* keeping(["2026-12-17", "2026-12-31"])
      yield* answered
      yield* at("2027-01-01T08:00:00Z")
      yield* fake.setEntries(nothing)
      assert.deepStrictEqual(yield* answered, { days: [], unknown: ["empty_in_january"] })
      assert.notInclude(yield* outcomes, "fake stale", "read and stored, not kept")
    }).pipe(Effect.scoped))
})

describe("a kept window in a municipality that declares treeDayOnly", () => {
  it.effect("with a bin day ahead it reads as it did (no no_bin_day_confirmed) for the hour; the empty answer then reads as declared", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T08:00:00Z")
      const fake = yield* Testing.makeFake({
        coverage: { served: [muni], excluded: [], treeDayOnly: [{ municipality: muni }] },
        entries: [{
          address: home,
          schedules: [
            { type: PickupType.Grey, dates: [d("2026-12-16")] },
            { type: PickupType.Tree, dates: [d("2027-01-09")] }
          ]
        }]
      })
      const cal = yield* isolate(yield* memory, fake)
      const reasons = cal.run((calendar, located) => Effect.map(calendar.unresolved(located), (all) => Arr.map(all, (u) => u.reason)))
      assert.deepStrictEqual(yield* reasons, [])
      yield* TestClock.adjust("13 hours")
      yield* fake.setEntries(nothing)
      assert.deepStrictEqual(yield* reasons, [], "the bin day on the 16th is still ahead")
      yield* TestClock.adjust("1 hour")
      assert.deepStrictEqual(yield* reasons, ["no_bin_day_confirmed"])
    }).pipe(Effect.scoped))
})

describe("two isolates, one of which reads the store late (KV's lag)", () => {
  /**
   * A view of `shared` that, while `lagging` is on, answers each key with what it first read there, as a location whose
   * KV still shows an older value; its writes reach `shared` at once.
   */
  const lagged = (shared: KVS.KeyValueStore, lagging: Ref.Ref<boolean>) =>
    Effect.map(Ref.make<Record<string, Option.Option<string>>>({}), (seen) =>
      KVS.KeyValueStore.of({
        ...shared,
        get: (key) =>
          Effect.flatMap(Ref.get(lagging), (late) =>
            Effect.flatMap(Ref.get(seen), (copies) => {
              const copy = copies[key]
              return late && copy !== undefined
                ? Effect.succeed(Option.getOrUndefined(copy))
                : Effect.tap(shared.get(key), (value) => Ref.update(seen, (all) => ({ ...all, [key]: Option.fromUndefinedOr(value) })))
            }))
      }))

  it.effect("the hour restarts by at most the lag, and the empty answer is believed in the end", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T08:00:00Z")
      const shared = yield* memory
      const lagging = yield* Ref.make(false)
      const fake = yield* Testing.makeFake({ entries: dated(...SAMPLE_DAYS) })
      const a = yield* isolate(shared, fake)
      const b = yield* isolate(yield* lagged(shared, lagging), fake)
      const days = (i: typeof a) => i.days
      assert.deepStrictEqual(yield* days(a), SAMPLE_DAYS)
      assert.deepStrictEqual(yield* days(b), SAMPLE_DAYS, "B has read the stored window")
      yield* Ref.set(lagging, true)

      yield* TestClock.adjust("13 hours")
      yield* fake.setEntries(nothing)
      assert.deepStrictEqual(yield* days(a), SAMPLE_DAYS, "A keeps it and marks it")
      yield* TestClock.adjust("50 seconds")
      assert.deepStrictEqual(yield* days(b), SAMPLE_DAYS, "B still sees no mark: reads, keeps it, and marks it again")
      assert.strictEqual((yield* fake.calls).schedules, 3)

      yield* TestClock.adjust(Duration.sum(Duration.minutes(59), Duration.seconds(20)))
      assert.deepStrictEqual(yield* days(a), SAMPLE_DAYS, "an hour after A's mark, under B's: no request")
      assert.strictEqual((yield* fake.calls).schedules, 3)
      yield* TestClock.adjust("1 minute")
      assert.deepStrictEqual(yield* days(a), [], "an hour after B's mark: the empty answer is believed")
      assert.strictEqual((yield* fake.calls).schedules, 4)
      yield* Ref.set(lagging, false)
      assert.deepStrictEqual(yield* days(b), [], "and B reads it once it sees the store")
      assert.strictEqual((yield* fake.calls).schedules, 4)
    }).pipe(Effect.scoped))
})
