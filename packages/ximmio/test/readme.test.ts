/** The README example, run against the in-memory Ximmio. */
import { assert, describe, it } from "@effect/vitest"
import { Calendar, PickupType, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import { TestClock } from "effect/testing"
import { collectors, Tenant, Testing, Ximmio } from "../src/index.ts"

describe("README", () => {
  it.effect("usage example", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-10T12:00:00Z")))
      const program = Effect.gen(function*() {
        const calendar = yield* Calendar.Calendar
        const home = yield* calendar.resolve({ postCode: "0000 zz", houseNumber: 1 })
        const pickups = yield* calendar.upcoming(home, { days: 14 })
        return Arr.map(pickups, (pickup) => `${pickup.date} (+${pickup.daysFromToday}): ${PickupType.label(pickup.type).en}`)
      })
      // The README's `Live`, with the in-memory Ximmio in place of FetchHttpClient
      // and in-memory layers in place of PDOK.
      const Test = Calendar.layer(collectors).pipe(
        Layer.provide(Ximmio.layer.pipe(Layer.provide(CoreTesting.layerRegister({})))),
        Layer.provide(ResponseCache.layerNone),
        Layer.provide(CoreTesting.layerLocator({ "0000ZZ": [Tenant.tenants[0].served[0]] })),
        Layer.provide(Layer.succeed(HttpClient.HttpClient, Testing.fakeHttpClient()))
      )
      assert.deepStrictEqual(yield* program.pipe(Effect.provide(Test)), [
        "2026-12-11 (+1): packaging (plastic, metal and drink cartons)",
        "2026-12-16 (+6): paper and cardboard",
        "2026-12-21 (+11): garden and food waste (green bin)"
      ])
    }))
})
