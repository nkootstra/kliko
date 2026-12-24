/**
 * `Coverage.uncarried`: a collection the calendar does not carry in a municipality (paper collected by clubs, say).
 * Its note goes with every answer for a home there without a day of that type, read from the registry when asked:
 * never stored, so cached and stale answers carry it too. A home with such a day gets no note, and no address
 * answer changes.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as KVS from "effect/persistence/KeyValueStore"
import * as Redacted from "effect/Redacted"
import { TestClock } from "effect/testing"
import { Calendar, type Collector, Municipality, PickupType, PlainDate, ResponseCache, SealedStore, Testing } from "../src/index.ts"

const NOTE = "Local clubs collect paper in Testgemeente. Kliko does not know their days."
const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))
const secret = Redacted.make(SealedStore.CacheSecret.make("a-test-secret-that-is-long-enough-1234"))
const range = { from: PlainDate.PlainDate.make("2027-01-04"), to: PlainDate.PlainDate.make("2027-01-10") }

const declared: Collector.Coverage = {
  served: [Testing.testMunicipality],
  excluded: [],
  uncarried: [{ municipality: Testing.testMunicipality, types: ["PAPER"], note: NOTE }]
}
const withoutPaper = Arr.map(Testing.sampleEntries, (entry) => ({
  ...entry,
  schedules: Arr.filter(entry.schedules, (s) => !PickupType.equals(s.type, PickupType.Paper))
}))

const uncached = (collector: Collector.WasteCollector) =>
  Calendar.layerOf(collector).pipe(Layer.provide(ResponseCache.layerNone), Layer.provide(Testing.layerLocator()))

const notes = Effect.gen(function*() {
  const calendar = yield* Calendar.Calendar
  const home = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })
  const answer = yield* calendar.answer(home, range)
  const next = yield* calendar.answerNext(home)
  return { home, lookup: yield* calendar.uncarried(home), answer: answer.uncarried, next: next.answer.uncarried }
})

describe("Calendar: collections a calendar does not carry", () => {
  it.effect("a home without a day of the type gets the note with every answer, an empty one included", () =>
    Effect.gen(function*() {
      yield* at("2027-01-04T08:00:00Z")
      const fake = yield* Testing.makeFake({ coverage: declared, entries: withoutPaper })
      const got = yield* Effect.provide(notes, uncached(fake))
      assert.deepStrictEqual([got.lookup, got.answer, got.next], [[NOTE], [NOTE], [NOTE]])
      // A day with nothing collected (a Tuesday) still carries it.
      const empty = yield* Effect.provide(
        Effect.flatMap(Effect.service(Calendar.Calendar), (c) => c.answer(got.home, { from: PlainDate.PlainDate.make("2027-01-05"), to: PlainDate.PlainDate.make("2027-01-05") })),
        uncached(fake)
      )
      assert.deepStrictEqual(empty.pickups, [])
      assert.deepStrictEqual(empty.uncarried, [NOTE])
    }))

  it.effect("a home whose calendar holds a day of the type gets no note", () =>
    Effect.gen(function*() {
      yield* at("2027-01-04T08:00:00Z")
      const fake = yield* Testing.makeFake({ coverage: declared })
      const got = yield* Effect.provide(notes, uncached(fake))
      assert.deepStrictEqual([got.lookup, got.answer, got.next], [[], [], []])
    }))

  it.effect("another municipality gets no note, and the address answer is the same as without the declaration", () =>
    Effect.gen(function*() {
      yield* at("2027-01-04T08:00:00Z")
      const elsewhere = { ...declared, uncarried: [{ municipality: Municipality.make("9998", "Andergemeente"), types: ["PAPER"] as const, note: NOTE }] }
      const other = yield* Effect.provide(notes, uncached(yield* Testing.makeFake({ coverage: elsewhere, entries: withoutPaper })))
      assert.deepStrictEqual([other.lookup, other.answer, other.next], [[], [], []])
      const plain = yield* Effect.provide(notes, uncached(yield* Testing.makeFake({ entries: withoutPaper })))
      const marked = yield* Effect.provide(notes, uncached(yield* Testing.makeFake({ coverage: declared, entries: withoutPaper })))
      assert.deepStrictEqual(marked.home, plain.home)
      assert.deepStrictEqual(plain.lookup, [])
    }))

  it.effect("is read from the registry when asked, never stored: a cached calendar and a stale one carry it, and drop it with the declaration", () =>
    Effect.gen(function*() {
      yield* at("2027-01-04T08:00:00Z")
      const store = Layer.fresh(KVS.layerMemory)
      const built = yield* Layer.build(store)
      const shared = Layer.succeedContext(built)
      const cachedOver = (collector: Collector.WasteCollector) =>
        Calendar.layerOf(collector).pipe(
          Layer.provide(ResponseCache.layer({ secret })),
          Layer.provide(Testing.layerLocator()),
          Layer.provide(shared)
        )
      const plain = yield* Testing.makeFake({ entries: withoutPaper })
      // Stored without the declaration.
      assert.deepStrictEqual((yield* Effect.provide(notes, cachedOver(plain))).answer, [])
      // The same collector and stored calendar, now declared: the note is there, read from the store.
      const marked: Collector.WasteCollector = { ...plain, coverage: declared }
      const before = yield* plain.calls
      const fromStore = yield* Effect.provide(notes, cachedOver(marked))
      assert.deepStrictEqual([fromStore.lookup, fromStore.answer, fromStore.next], [[NOTE], [NOTE], [NOTE]])
      assert.deepStrictEqual(yield* plain.calls, before, "answered from the store")
      // Down past fresh: served stale, still with the note.
      yield* plain.setDown(true)
      yield* TestClock.adjust("1 day")
      const stale = yield* Effect.provide(notes, cachedOver(marked))
      assert.deepStrictEqual([stale.lookup, stale.answer, stale.next], [[NOTE], [NOTE], [NOTE]])
      // And without the declaration again, none.
      assert.deepStrictEqual((yield* Effect.provide(notes, cachedOver(plain))).answer, [])
    }).pipe(Effect.scoped))

  it.effect("a collector that cannot answer leaves the note in for a lookup: Kliko then knows no day", () =>
    Effect.gen(function*() {
      yield* at("2027-01-04T08:00:00Z")
      const fake = yield* Testing.makeFake({ coverage: declared })
      const layer = uncached(fake)
      const home = yield* Effect.provide(Effect.flatMap(Effect.service(Calendar.Calendar), (c) => c.resolve({ postCode: "0000ZZ", houseNumber: 1 })), layer)
      yield* fake.setDown(true)
      assert.deepStrictEqual(yield* Effect.provide(Effect.flatMap(Effect.service(Calendar.Calendar), (c) => c.uncarried(home)), layer), [NOTE])
    }))
})
