/**
 * A municipality ROVA takes over on a known date, through the Calendar and
 * the in-memory ROVA: before the first day an address there resolves to ROVA
 * with the collector until then named, none of ROVA's days before the first
 * day are shown, and those days are a gap, never "no pickups".
 */
import { assert, describe, it } from "@effect/vitest"
import { Calendar, Locator, Municipality, PlainDate, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { TestClock } from "effect/testing"
import { Registry, Rova, Testing, toCollector } from "../src/index.ts"

const d = (day: string) => PlainDate.PlainDate.make(day)
const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))

const testdorp = Municipality.make("9999", "Testgemeente")
const previous = { collector: "Vorige", website: "https://vorige.example" }

/** ROVA's registry with Testgemeente (ROVA's number 99) taken over on 1 January 2027. */
const registry: Registry.Registry = {
  ...Registry.registry,
  served: [...Registry.registry.served, { rovaId: 99, municipality: testdorp }],
  starts: [{ municipality: testdorp, firstDay: d("2027-01-01"), previous }]
}

/** A home ROVA already lists days for in December 2026, before its first day there. */
const rova: Testing.FakeRova = {
  "0180ZZ:1:": { street: "Teststraat", city: "TESTDORP", rovaId: 99, entries: Testing.defaultEntries }
}

const calendar = Effect.gen(function*() {
  const locator = yield* CoreTesting.makeLocator({ "0180ZZ": [testdorp] })
  const api = yield* Rova
  return yield* Effect.service(Calendar.Calendar).pipe(
    Effect.provide(Calendar.layerOf(toCollector(registry, api)).pipe(
      Layer.provide(ResponseCache.layerNone),
      Layer.provide(Layer.succeed(Locator.Locator, locator))
    ))
  )
})

const home = { postCode: "0180ZZ", houseNumber: 1 }

describe("a municipality ROVA takes over on a known date", () => {
  it.effect("before the first day: ROVA answers, names the collector until then, and shows none of its earlier days", () =>
    Effect.gen(function*() {
      yield* at("2026-12-20T10:00:00Z")
      const cal = yield* calendar
      const located = yield* cal.resolve(home)
      assert.strictEqual(located.collector.id, "rova")
      assert.deepStrictEqual(located.start, { firstDay: d("2027-01-01"), previous })
      const answer = yield* cal.answer(located, { from: d("2026-12-20"), to: d("2027-01-31") })
      const days = Arr.map(answer.pickups, (p) => p.date)
      assert.isNotEmpty(days)
      assert.isTrue(Arr.every(days, (day) => day >= "2027-01-01"), "no ROVA day before its first day")
      assert.deepStrictEqual(answer.gaps, [
        Calendar.Gap.BeforeStart({ days: { from: d("2026-12-20"), to: d("2026-12-31") }, firstDay: d("2027-01-01"), collector: "ROVA", previous })
      ])
    }).pipe(Effect.provide(Rova.layerTest(rova))))

  it.effect("from the first day: ROVA's days, with no start or gap left", () =>
    Effect.gen(function*() {
      yield* at("2027-01-05T10:00:00Z")
      const cal = yield* calendar
      const located = yield* cal.resolve(home)
      assert.isUndefined(located.start)
      const answer = yield* cal.answer(located, { from: d("2027-01-05"), to: d("2027-01-31") })
      assert.isNotEmpty(answer.pickups)
      assert.deepStrictEqual(answer.gaps, [])
    }).pipe(Effect.provide(Rova.layerTest(rova))))
})
