/**
 * The live checks' bar for "the calendar runs ahead": next year in December,
 * two weeks out otherwise, moved (never lowered otherwise) by a dated switch.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import { TestClock } from "effect/testing"
import { Calendar, type Collector, Municipality, PlainDate, ResponseCache, Testing } from "../src/index.ts"

const d = (date: string) => PlainDate.PlainDate.make(date)
const window = (firstDay?: string, lastDay?: string): Collector.Window => ({
  firstDay: firstDay === undefined ? Option.none() : Option.some(d(firstDay)),
  lastDay: lastDay === undefined ? Option.none() : Option.some(d(lastDay))
})

describe("Testing.reach", () => {
  it("asks for next year in December and two weeks out otherwise", () => {
    assert.strictEqual(Testing.reach(d("2026-12-14")), "2027-01-31")
    assert.strictEqual(Testing.reach(d("2026-12-01")), "2027-01-31")
    assert.strictEqual(Testing.reach(d("2026-11-30")), "2026-12-14")
    assert.strictEqual(Testing.reach(d("2027-06-10"), window()), "2027-06-24")
  })

  // Today the Calendar routes nothing to a collector before its first day, so this only matters once a live
  // test can preview a start (see the follow-ups in docs/ARCHITECTURE.md).
  it("holds a collector that starts later to two weeks past its first day", () => {
    assert.strictEqual(Testing.reach(d("2026-12-14"), window("2027-01-01")), "2027-01-31")
    assert.strictEqual(Testing.reach(d("2026-12-14"), window("2027-07-01")), "2027-07-15")
    // A first day already past changes nothing.
    assert.strictEqual(Testing.reach(d("2027-06-10"), window("2027-01-01")), "2027-06-24")
  })

  it("holds a collector that hands over before the bar to its own calendar, up to its last day", () => {
    // Arnhem's handover: in December next year's calendar is required while the window reaches past January.
    assert.strictEqual(Testing.reach(d("2026-12-14"), window(undefined, "2027-06-30")), "2027-01-31")
    // Two weeks out from mid-June is past the last day: a pickup in its last two weeks is enough.
    assert.strictEqual(Testing.reach(d("2027-06-20"), window(undefined, "2027-06-30")), "2027-06-16")
    // In December, a collector handing over on 31 December owes no January.
    assert.strictEqual(Testing.reach(d("2026-12-14"), window(undefined, "2026-12-31")), "2026-12-17")
    // Never a window under two weeks: from early June, the bar stops at two weeks before the last day.
    assert.strictEqual(Testing.reach(d("2027-06-10"), window(undefined, "2027-06-30")), "2027-06-16")
    assert.strictEqual(Testing.reach(d("2027-06-15"), window(undefined, "2027-06-30")), "2027-06-16")
    // A last day well after the bar changes nothing.
    assert.strictEqual(Testing.reach(d("2027-05-01"), window(undefined, "2027-06-30")), "2027-05-15")
  })
})

describe("Testing.startsDue", () => {
  it("names a start once its first day has come, and none before", () => {
    const later = Municipality.make("9997", "Later")
    const collectors = [{
      id: "new",
      name: "New",
      coverage: { served: [later], excluded: [], starts: [{ municipality: later, firstDay: PlainDate.PlainDate.make("2027-01-01") }] }
    }]
    assert.deepStrictEqual(Testing.startsDue(collectors, PlainDate.PlainDate.make("2026-12-31")), [])
    assert.deepStrictEqual(Testing.startsDue(collectors, PlainDate.PlainDate.make("2027-01-01")), ["Later (2027-01-01)"])
  })
})

describe("Testing.preview", () => {
  const muni = Testing.testMunicipality
  const fakes = Effect.gen(function*() {
    const old = yield* Testing.makeFake({
      id: "old",
      coverage: { served: [muni], excluded: [], handovers: [{ municipality: muni, lastDay: d("2027-01-03"), to: "New" }] }
    })
    const fresh = yield* Testing.makeFake({
      id: "new",
      coverage: { served: [muni], excluded: [], starts: [{ municipality: muni, firstDay: d("2027-01-04") }] }
    })
    return [old, fresh] as const
  })
  const calendarOver = (collectors: Arr.NonEmptyReadonlyArray<Collector.WasteCollector>) =>
    Effect.provide(
      Effect.service(Calendar.Calendar),
      Calendar.layerOf(...collectors).pipe(Layer.provide(ResponseCache.layerNone), Layer.provide(Testing.layerLocator()))
    )

  it.effect("routes a municipality to the collector that starts there before its first day, and to nothing else", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-14T10:00:00Z")))
      const [old, fresh] = yield* fakes
      const real = yield* calendarOver([fresh, old])
      assert.strictEqual((yield* real.resolve({ postCode: "0000ZZ", houseNumber: 1 })).collector.id, "old")
      const previewed = yield* calendarOver(Testing.preview([fresh, old], muni))
      assert.strictEqual((yield* previewed.resolve({ postCode: "0000ZZ", houseNumber: 1 })).collector.id, "new")
      assert.strictEqual((yield* old.calls).findAddresses, 1, "the old collector is asked only by the real calendar")
    }))

  it("compares from the first day while it is ahead, and says whether it is", () => {
    const starting = window("2027-01-04")
    assert.isTrue(Testing.startsLater(starting, d("2026-12-14")))
    assert.strictEqual(Testing.firstAsked(starting, d("2026-12-14")), "2027-01-04")
    assert.isFalse(Testing.startsLater(starting, d("2027-01-04")))
    assert.strictEqual(Testing.firstAsked(starting, d("2027-02-01")), "2027-02-01")
    assert.isFalse(Testing.startsLater(window(), d("2026-12-14")))
    assert.strictEqual(Testing.firstAsked(window(), d("2026-12-14")), "2026-12-14")
  })
})
