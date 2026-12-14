/**
 * Collections a collector lists but Kliko cannot date (`unresolved`): they are
 * reported as such and never become pickups, next pickups or bins to put out,
 * through the cache too. Postcode 0000ZZ only.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as KVS from "effect/persistence/KeyValueStore"
import * as Redacted from "effect/Redacted"
import { TestClock } from "effect/testing"
import {
  Calendar,
  type Collector,
  type PickupSchedule,
  PickupType,
  PlainDate,
  ResponseCache,
  SealedStore,
  Testing,
  unresolvedSchedule
} from "../src/index.ts"

const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))
const secret = Redacted.make(SealedStore.CacheSecret.make("a-test-secret-that-is-long-enough-1234"))

/** The sample schedules without GREY, and GREY instead as a 4-weekly route with no known start week. */
const withUndatedGrey: ReadonlyArray<PickupSchedule> = [
  ...Arr.filter(Testing.sampleSchedules, (s) => !PickupType.equals(s.type, PickupType.Grey)),
  unresolvedSchedule(PickupType.Grey, "start_date_unknown")
]

const fakeWith = (schedules: ReadonlyArray<PickupSchedule>, coverage?: Collector.Coverage) =>
  Testing.makeFake({
    entries: [{ address: Testing.testAddress("1000000001", "1", null, null), schedules }],
    ...(coverage === undefined ? {} : { coverage })
  })

const run = <A, E>(
  collector: Collector.WasteCollector,
  body: (calendar: Calendar.Calendar["Service"], home: Calendar.Located) => Effect.Effect<A, E>,
  cache: Layer.Layer<ResponseCache.ResponseCache, never, KVS.KeyValueStore> = ResponseCache.layerNone
) =>
  Effect.gen(function*() {
    const calendar = yield* Calendar.Calendar
    const home = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })
    return yield* body(calendar, home)
  }).pipe(
    Effect.provide(
      Calendar.layerOf(collector).pipe(Layer.provide(cache), Layer.provide(Testing.layerLocator()), Layer.provide(KVS.layerMemory))
    )
  )

const isGrey = (p: { readonly type: PickupType.PickupType }) => PickupType.equals(p.type, PickupType.Grey)

describe("Calendar.unresolved", () => {
  it.effect("names a collection the collector lists without dates, and shows none of its days", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const fake = yield* fakeWith(withUndatedGrey)
      yield* run(fake, (calendar, home) =>
        Effect.gen(function*() {
          assert.deepStrictEqual(yield* calendar.unresolved(home), [{ type: PickupType.Grey, reason: "start_date_unknown" }])
          const upcoming = yield* calendar.upcoming(home, { days: 366 })
          assert.isTrue(Arr.isReadonlyArrayNonEmpty(upcoming), "the other types still show")
          assert.isFalse(Arr.some(upcoming, isGrey), "no day is invented for it")
          assert.isTrue(Option.isNone(yield* calendar.next(home, PickupType.Grey)), "no next pickup either")
        }))
    }))

  it.effect("is empty when every collection has dates", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      yield* run(yield* Testing.makeFake(), (calendar, home) =>
        Effect.map(calendar.unresolved(home), (list) => assert.deepStrictEqual(list, [])))
    }))

  it.effect("never turns an unresolved schedule into days, even if a collector sends some", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      // A collector bug: dates on an unresolved schedule. They must not leak.
      const sloppy: PickupSchedule = { ...unresolvedSchedule(PickupType.Grey, "rule_not_understood"), dates: [PlainDate.PlainDate.make("2026-12-15")] }
      yield* run(yield* fakeWith([sloppy]), (calendar, home) =>
        Effect.gen(function*() {
          assert.deepStrictEqual(yield* calendar.upcoming(home, { days: 30 }), [])
          assert.deepStrictEqual(yield* calendar.on(home, PlainDate.PlainDate.make("2026-12-15")), [])
          assert.deepStrictEqual(yield* calendar.knownUntil(home), Option.none())
          assert.deepStrictEqual(yield* calendar.unresolved(home), [{ type: PickupType.Grey, reason: "rule_not_understood" }])
        }))
    }))

  it.effect("survives the sealed cache: a cached answer still reports it", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const fake = yield* fakeWith(withUndatedGrey)
      const cache = ResponseCache.layer({ secret })
      yield* run(fake, (calendar, home) =>
        Effect.gen(function*() {
          const first = yield* calendar.unresolved(home)
          const again = yield* calendar.unresolved(home)
          assert.deepStrictEqual(again, first)
          assert.deepStrictEqual(again, [{ type: PickupType.Grey, reason: "start_date_unknown" }])
          assert.strictEqual((yield* fake.calls).schedules, 1, "the second answer came from the cache")
        }), cache)
    }))
})
