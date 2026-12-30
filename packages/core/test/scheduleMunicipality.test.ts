/**
 * The `Calendar` passes the municipality it routed the address under to every `schedules` call: the located
 * collector's days, its year ahead (`unresolved`, `knownUntil`) and, across a switch, the next collector's. Ximmio's
 * `leftOut` (Oudewater, on the tenant it shares with Woerden) reads it; a call without it would silently drop the
 * notice. Over no cache, so each call reaches the collector.
 */
import { assert, describe, it } from "@effect/vitest"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { TestClock } from "effect/testing"
import { type Collector, Calendar, PlainDate, ResponseCache, Testing } from "../src/index.ts"

const d = (date: string) => PlainDate.PlainDate.make(date)
const muni = Testing.testMunicipality

/** A collector that records the municipality of every `schedules` call. */
const recording = (collector: Collector.WasteCollector, seen: Array<string>): Collector.WasteCollector => ({
  ...collector,
  schedules: (query) => Effect.suspend(() => {
    seen.push(query.municipality?.code ?? "none")
    return collector.schedules(query)
  })
})

describe("the municipality in every schedules call", () => {
  it.effect("reaches the located collector and, across a switch, the next collector's year ahead", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2027-01-02T10:00:00Z")))
      const old: Array<string> = []
      const next: Array<string> = []
      const before = recording(
        yield* Testing.makeFake({
          id: "old",
          name: "Old Collector",
          coverage: { served: [muni], excluded: [], handovers: [{ municipality: muni, lastDay: d("2027-01-03"), to: "New Collector" }] }
        }),
        old
      )
      const after = recording(
        yield* Testing.makeFake({
          id: "new",
          name: "New Collector",
          coverage: { served: [muni], excluded: [], starts: [{ municipality: muni, firstDay: d("2027-01-04") }] }
        }),
        next
      )
      const calendar = yield* Effect.provide(
        Effect.service(Calendar.Calendar),
        Calendar.layerOf(after, before).pipe(Layer.provide(ResponseCache.layerNone), Layer.provide(Testing.layerLocator()))
      )
      const home = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })
      yield* calendar.unresolved(home, { from: d("2027-01-02"), to: d("2027-01-31") })
      assert.isAbove(old.length, 0)
      assert.isAbove(next.length, 0, "the question reaches the next collector's days")
      assert.deepStrictEqual([...new Set([...old, ...next])], [muni.code])
      old.length = 0
      next.length = 0
      yield* calendar.answer(home, { from: d("2027-01-02"), to: d("2027-01-31") })
      assert.isAbove(next.length, 0)
      assert.deepStrictEqual([...new Set([...old, ...next])], [muni.code])
    }))
})
