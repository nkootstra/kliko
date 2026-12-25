/**
 * `Coverage.treeDayOnly` in the core: the registry check (a served municipality without a dated switch, once), and
 * when another undated schedule leaves the `no_bin_day_confirmed` schedule out. What the declaration answers over
 * MCP is tested in `apps/mcp/test/treeDayOnly.test.ts`.
 */
import { assert, describe, it } from "@effect/vitest"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import { TestClock } from "effect/testing"
import {
  Calendar,
  type Collector,
  Municipality,
  PickupType,
  PlainDate,
  ResponseCache,
  Testing,
  unresolvedSchedule
} from "../src/index.ts"

const calendarOver = (collector: Collector.WasteCollector) =>
  Effect.provide(
    Effect.service(Calendar.Calendar),
    Calendar.layerOf(collector).pipe(Layer.provide(ResponseCache.layerNone), Layer.provide(Testing.layerLocator()))
  )

const declaring = (coverage: Partial<Collector.Coverage> = {}) => ({
  served: [Testing.testMunicipality],
  excluded: [],
  treeDayOnly: [{ municipality: Testing.testMunicipality }],
  ...coverage
})

const over = (coverage: Collector.Coverage) => Effect.flatMap(Testing.makeFake({ coverage }), (fake) => Effect.exit(calendarOver(fake)))

const handover: Collector.Handover = { municipality: Testing.testMunicipality, lastDay: PlainDate.PlainDate.make("2027-03-31"), to: "Next Collector" }

describe("Coverage.treeDayOnly in the registry", () => {
  it.effect("is accepted for a served municipality, and refused for one not served or listed twice", () =>
    Effect.gen(function*() {
      assert.isTrue(Exit.isSuccess(yield* over(declaring())))
      const elsewhere = { municipality: Municipality.make("9998", "Andergemeente") }
      assert.isTrue(Exit.hasDies(yield* over(declaring({ treeDayOnly: [elsewhere] }))))
      const own = { municipality: Testing.testMunicipality }
      assert.isTrue(Exit.hasDies(yield* over(declaring({ treeDayOnly: [own, own] }))))
    }))

  it.effect("is refused for a municipality with a dated switch, as an uncarried note is: it would not cross it", () =>
    Effect.gen(function*() {
      // The same handover without the declaration starts.
      assert.isTrue(Exit.isSuccess(yield* over({ served: [Testing.testMunicipality], excluded: [], handovers: [handover] })))
      assert.isTrue(Exit.hasDies(yield* over(declaring({ handovers: [handover] }))))
    }))
})

describe("no_bin_day_confirmed beside another undated schedule", () => {
  const tree = { type: PickupType.Tree, dates: [PlainDate.PlainDate.make("2027-01-09")] }
  const reasonsAt = (schedules: Testing.FakeEntry["schedules"], emptyInJanuary: boolean) =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2027-01-05T18:00:00Z")))
      const fake = yield* Testing.makeFake({
        coverage: declaring(),
        entries: [{ address: Testing.testAddress("1000000001", "1", null, null), schedules }]
      })
      const calendar = yield* calendarOver(emptyInJanuary ? { ...fake, emptyInJanuary: true } : fake)
      const at = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })
      return (yield* calendar.unresolved(at)).map((u) => u.reason)
    })

  it.effect("is left out where empty_in_january already says Kliko knows no collection at the address", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* reasonsAt([], true), ["empty_in_january"])
      // Without empty_in_january the same empty home gets it.
      assert.deepStrictEqual(yield* reasonsAt([], false), ["no_bin_day_confirmed"])
    }))

  it.effect("stays beside an undated schedule about one type: that says nothing about the other bins", () =>
    Effect.gen(function*() {
      const paper = unresolvedSchedule(PickupType.Paper, "not_published")
      assert.deepStrictEqual(yield* reasonsAt([tree, paper], false), ["not_published", "no_bin_day_confirmed"])
      assert.deepStrictEqual(yield* reasonsAt([tree, paper], true), ["not_published", "no_bin_day_confirmed"])
    }))
})
