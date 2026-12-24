/**
 * A collector that keeps no history across New Year (`emptyInJanuary`): in January, in Amsterdam, an address
 * whose calendar has no day at all is answered `empty_in_january` ("Kliko does not know, check with your collector"), never a home
 * without kerbside pickups. Decided when the question is answered, from the clock, so a window cached empty on
 * 31 December reads as unknown at midnight, one cached on 31 January as before on 1 February, and a stale window
 * served in an outage follows the same rule. Homes with days, and collectors that do not declare it, never change.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as KVS from "effect/persistence/KeyValueStore"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"
import { TestClock } from "effect/testing"
import { Address, Calendar, type Collector, PickupType, PlainDate, ResponseCache, SealedStore, Testing, unresolvedSchedule } from "../src/index.ts"

const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))
const secret = Redacted.make(SealedStore.CacheSecret.make("a-test-secret-that-is-long-enough-1234"))
const d = (date: string) => PlainDate.PlainDate.make(date)
const muni = Testing.testMunicipality

const home = (id: string, houseNumber: string) =>
  Address.Address.make({ ...Arr.headNonEmpty(Testing.sampleEntries).address, id: Address.Address.fields.id.make(id), houseNumber })
/** The sample homes, at number 50 an address the collector lists without a single day. */
const bare = home("3000000001", "50")
/** At number 51 an address with one collection the collector lists but has not dated: no day, yet not empty. */
const undated = home("3000000002", "51")
const entries = [
  ...Testing.sampleEntries,
  { address: bare, schedules: [] },
  { address: undated, schedules: [unresolvedSchedule(PickupType.Paper, "not_published")] }
]

/** A cached Calendar over a fake that declares `emptyInJanuary` (or not), and how to ask it. */
const setUp = (declared = true) =>
  Effect.gen(function*() {
    const fake = yield* Testing.makeFake({ entries })
    const collector: Collector.WasteCollector = declared ? { ...fake, emptyInJanuary: true } : fake
    return { fake, ...(yield* asking(collector)) }
  })

/** How to ask a cached Calendar over these collectors. */
const asking = (...collectors: [Collector.WasteCollector, ...Array<Collector.WasteCollector>]) =>
  Effect.gen(function*() {
    const calendar = yield* Layer.build(
      Calendar.layerOf(...collectors).pipe(
        Layer.provide(ResponseCache.layer({ secret })),
        Layer.provide(Testing.layerLocator()),
        Layer.provide(KVS.layerMemory)
      )
    )
    const run = <A, E>(f: (c: Calendar.Calendar["Service"]) => Effect.Effect<A, E>) =>
      Effect.provide(Effect.flatMap(Effect.service(Calendar.Calendar), f), calendar)
    /** What a home's answer for the coming two weeks says: its days, the last known day, and what Kliko cannot date. */
    const seen = (houseNumber: number) =>
      run((c) =>
        Effect.gen(function*() {
          const home = yield* c.resolve({ postCode: "0000ZZ", houseNumber })
          const today = yield* PlainDate.today()
          const answer = yield* c.answer(home, { from: today, to: PlainDate.addDays(today, 14) })
          return {
            days: answer.pickups.length,
            knownUntil: Option.getOrNull(answer.knownUntil),
            unknown: Arr.map(answer.unresolved, (u) => `${PickupType.key(u.type)}: ${u.reason}`)
          }
        }))
    /** What the live tests read (`Calendar.pickups` from the look-back, judged by `CoreTesting.calendarOf`). */
    const judged = (houseNumber: number) =>
      run((c) =>
        Effect.gen(function*() {
          const home = yield* c.resolve({ postCode: "0000ZZ", houseNumber })
          const today = yield* PlainDate.today()
          const all = yield* c.pickups(home, { from: Testing.lookBack(today), to: PlainDate.addDays(today, 366) })
          return Testing.calendarOf(all, today)
        }))
    return { seen, judged }
  })

const UNKNOWN = ["ALL_COLLECTIONS: empty_in_january"]

describe("an empty calendar in January, at a collector that declares emptyInJanuary", () => {
  it.effect("is unknown from midnight on 1 January to midnight on 1 February in Amsterdam, read from a window cached before", () =>
    Effect.gen(function*() {
      yield* at("2026-12-31T22:59:00Z") // 23:59 on 31 December in Amsterdam: cached empty
      const { seen } = yield* setUp()
      assert.deepStrictEqual(yield* seen(50), { days: 0, knownUntil: null, unknown: [] })
      yield* at("2026-12-31T23:01:00Z") // 00:01 on 1 January
      assert.deepStrictEqual(yield* seen(50), { days: 0, knownUntil: null, unknown: UNKNOWN })
      yield* at("2027-01-31T22:59:00Z") // 23:59 on 31 January
      assert.deepStrictEqual(yield* seen(50), { days: 0, knownUntil: null, unknown: UNKNOWN })
      yield* at("2027-01-31T23:01:00Z") // 00:01 on 1 February: the window cached two minutes before is read as before
      assert.deepStrictEqual(yield* seen(50), { days: 0, knownUntil: null, unknown: [] })
    }).pipe(Effect.scoped))

  it.effect("a stale window served in an outage follows the same rule", () =>
    Effect.gen(function*() {
      yield* at("2026-12-31T12:00:00Z")
      const { fake, seen } = yield* setUp()
      yield* seen(50)
      yield* fake.setDown(true)
      yield* at("2027-01-01T06:00:00Z") // a window from last year: read again, refused, served stale
      assert.deepStrictEqual(yield* seen(50), { days: 0, knownUntil: null, unknown: UNKNOWN })
      yield* fake.setDown(false)
      yield* at("2027-01-31T12:00:00Z")
      assert.deepStrictEqual(yield* seen(50), { days: 0, knownUntil: null, unknown: UNKNOWN }, "read afresh on 31 January")
      yield* fake.setDown(true)
      yield* at("2027-02-01T06:00:00Z") // the window from 31 January, past fresh, served stale in February
      assert.deepStrictEqual(yield* seen(50), { days: 0, knownUntil: null, unknown: [] })
    }).pipe(Effect.scoped))

  it.effect("never changes a home with days, in January or out of it", () =>
    Effect.gen(function*() {
      yield* at("2026-12-31T22:59:00Z")
      const { seen } = yield* setUp()
      const december = yield* seen(1)
      yield* at("2026-12-31T23:01:00Z")
      const january = yield* seen(1)
      assert.deepStrictEqual(january.unknown, [])
      assert.isAbove(january.days, 0)
      assert.isNotNull(january.knownUntil)
      assert.deepStrictEqual(december.unknown, [])
    }).pipe(Effect.scoped))

  it.effect("the live tests still count a home without days as noSchedule in January, and a home with days as before", () =>
    Effect.gen(function*() {
      yield* at("2027-01-10T10:00:00Z")
      const { judged } = yield* setUp()
      // The nightly counts it (noSchedule), never fails on it: Calendar.pickups and calendarOf are unchanged.
      assert.strictEqual(yield* judged(50), "noSchedule")
      assert.strictEqual(yield* judged(1), "nextYear")
    }).pipe(Effect.scoped))

  it.effect("never changes an address with an undated collection and no day: it is not empty", () =>
    Effect.gen(function*() {
      yield* at("2027-01-10T10:00:00Z")
      const { seen } = yield* setUp()
      assert.deepStrictEqual(yield* seen(51), { days: 0, knownUntil: null, unknown: ["PAPER: not_published"] })
    }).pipe(Effect.scoped))

  it.effect("applies to the next collector after a switch, by its own declaration", () =>
    Effect.gen(function*() {
      // The old collector (no declaration, days at every home) collects through 12 January; the new one, which
      // declares it and lists number 50 without a day, from the 13th. A question from the 5th reaches its days.
      const before = yield* Testing.makeFake({
        id: "old",
        name: "Old Collector",
        entries: [...Testing.sampleEntries, { address: bare, schedules: [{ type: PickupType.Grey, dates: Testing.every("2026-12-01", 7, "2027-06-29") }] }],
        coverage: { served: [muni], excluded: [], handovers: [{ municipality: muni, lastDay: d("2027-01-12"), to: "New Collector" }] }
      })
      const after = yield* Testing.makeFake({
        id: "new",
        name: "New Collector",
        entries,
        coverage: { served: [muni], excluded: [], starts: [{ municipality: muni, firstDay: d("2027-01-13") }] }
      })
      yield* at("2027-01-05T10:00:00Z")
      const { seen } = yield* asking({ ...after, emptyInJanuary: true }, before)
      const reached = yield* seen(50)
      assert.isAbove(reached.days, 0, "the old collector's days until the switch")
      assert.deepStrictEqual(reached.unknown, UNKNOWN, "the new collector's empty calendar, in January")
    }).pipe(Effect.scoped))

  it.effect("never changes a collector that does not declare it", () =>
    Effect.gen(function*() {
      yield* at("2027-01-10T10:00:00Z")
      const { seen } = yield* setUp(false)
      assert.deepStrictEqual(yield* seen(50), { days: 0, knownUntil: null, unknown: [] })
    }).pipe(Effect.scoped))

  it.effect.prop(
    "is unknown exactly for an empty calendar asked in an Amsterdam January, whenever it was cached, and changes nothing else",
    {
      year: Schema.Literals([2026, 2027, 2028, 2029]),
      // The window is cached in the 24 hours from noon UTC on 31 December or 31 January, and read up to 12 hours later,
      // so the cache and the question fall on either side of midnight in Amsterdam (23:00 UTC).
      boundary: Schema.Literals(["january", "february"]),
      cachedAt: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1440 })),
      readAfter: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 720 })),
      shape: Schema.Literals(["empty", "dated", "undatedOnly"])
    },
    ({ boundary, cachedAt, readAfter, shape, year }) =>
      Effect.gen(function*() {
        const base = DateTime.toEpochMillis(DateTime.makeUnsafe(boundary === "january" ? `${year}-12-31T12:00:00Z` : `${year + 1}-01-31T12:00:00Z`))
        const cached = base + cachedAt * 60_000
        const asked = cached + readAfter * 60_000
        const around = PlainDate.fromEpochDay(Math.floor(base / 86_400_000))
        const schedules = shape === "empty"
          ? []
          : shape === "dated"
          ? [{ type: PickupType.Grey, dates: Arr.makeBy(66, (i) => PlainDate.addDays(around, -60 + i * 7)) }]
          : [unresolvedSchedule(PickupType.Paper, "not_published")]
        const entry = [{ address: Arr.headNonEmpty(Testing.sampleEntries).address, schedules }]
        // The declared collector is cached, as served; the reference without the declaration need not be.
        const answerer = (declared: boolean) =>
          Effect.gen(function*() {
            const fake = yield* Testing.makeFake({ entries: entry })
            const collector: Collector.WasteCollector = declared ? { ...fake, emptyInJanuary: true } : fake
            const context = yield* Layer.build(
              Calendar.layerOf(collector).pipe(
                Layer.provide(declared ? ResponseCache.layer({ secret }) : ResponseCache.layerNone),
                Layer.provide(Testing.layerLocator()),
                Layer.provide(KVS.layerMemory)
              )
            )
            const calendar = yield* Effect.provide(Effect.service(Calendar.Calendar), context)
            return Effect.gen(function*() {
              const house = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })
              const today = yield* PlainDate.today()
              return yield* calendar.answer(house, { from: today, to: PlainDate.addDays(today, 14) })
            })
          })
        yield* TestClock.setTime(cached)
        const flagged = yield* answerer(true)
        const plain = yield* answerer(false)
        yield* flagged
        yield* TestClock.setTime(asked)
        const withFlag = yield* flagged
        const without = yield* plain
        // Amsterdam is UTC+1 all winter, so its month is the UTC month an hour later.
        const january = DateTime.getPartUtc(DateTime.makeUnsafe(asked + 3_600_000), "month") === 1
        const isEmptyInJanuary = (u: { readonly reason: string }) => u.reason === "empty_in_january"
        assert.strictEqual(Arr.filter(withFlag.unresolved, isEmptyInJanuary).length, january && shape === "empty" ? 1 : 0)
        assert.deepStrictEqual({ ...withFlag, unresolved: Arr.filter(withFlag.unresolved, (u) => !isEmptyInJanuary(u)) }, without)
        assert.isFalse(Arr.some(without.unresolved, isEmptyInJanuary))
      }).pipe(Effect.scoped),
    { arbitrary: { runs: 50 } }
  )
})
