/**
 * A collector switch over the response cache: once the new collector's first day has begun in Amsterdam, no window
 * the old collector left in the store, fresh or stale, is shown for a day after its last. Routing is decided above
 * the cache from the registry's dates and today, and every key holds the collector's id and version, so the old
 * collector's entries can answer only for days in its own window.
 *
 * This pins the keys: it fails when collectors share schedule keys. Routing by date and Amsterdam's midnight are
 * pinned in `calendar.test.ts` and `startsAtMidnight.test.ts`, shared address keys in `cache.test.ts`. The switch is
 * on 4 January because on 1 January the New Year rule rereads a window from last year anyway, which would hide a
 * shared key while the new collector answers.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as KVS from "effect/persistence/KeyValueStore"
import * as Redacted from "effect/Redacted"
import * as Ref from "effect/Ref"
import { TestClock } from "effect/testing"
import { Calendar, PickupType, PlainDate, ResponseCache, SealedStore, Testing } from "../src/index.ts"

const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))
const d = (date: string) => PlainDate.PlainDate.make(date)
const secret = Redacted.make(SealedStore.CacheSecret.make("a-test-secret-that-is-long-enough-1234"))
const muni = Testing.testMunicipality

/**
 * The old collector collects through 3 January and publishes on past it; the new one (paper every Monday) from the 4th.
 * `cache` adds options, as pre-caching does with `refreshAfter`.
 */
const switchingWith = (cache: Partial<ResponseCache.Options> = {}) => Effect.gen(function*() {
  const before = yield* Testing.makeFake({
    id: "old",
    name: "Old Collector",
    coverage: { served: [muni], excluded: [], handovers: [{ municipality: muni, lastDay: d("2027-01-03"), to: "New Collector" }] }
  })
  const after = yield* Testing.makeFake({
    id: "new",
    name: "New Collector",
    entries: Arr.map(Testing.sampleEntries, (entry) => ({ ...entry, schedules: [{ type: PickupType.Paper, dates: Testing.every("2026-12-07", 7, "2027-06-28") }] })),
    coverage: { served: [muni], excluded: [], starts: [{ municipality: muni, firstDay: d("2027-01-04") }] }
  })
  const calendar = yield* Layer.build(
    Calendar.layerOf(after, before).pipe(
      Layer.provide(ResponseCache.layer({ secret, ...cache })),
      Layer.provide(Testing.layerLocator()),
      Layer.provide(KVS.layerMemory)
    )
  )
  const run = <A, E>(f: (c: Calendar.Calendar["Service"]) => Effect.Effect<A, E>) =>
    Effect.provide(Effect.flatMap(Effect.service(Calendar.Calendar), f), calendar)
  /** The types shown from 4 to 31 January, or the failure's tag. */
  const january = run((c) =>
    Effect.flatMap(c.resolve({ postCode: "0000ZZ", houseNumber: 1 }), (home) =>
      Effect.map(c.pickups(home, { from: d("2027-01-04"), to: d("2027-01-31") }), (all) => Arr.dedupe(Arr.map(all, (p) => PickupType.key(p.type))))))
  return { before, after, run, january }
})
const switching = switchingWith()

describe("a collector switch over the cache", () => {
  it.effect("after the first day, neither a fresh nor a stale window of the old collector is shown", () =>
    Effect.gen(function*() {
      const { before, after, run, january } = yield* switching
      const types = (from: string, to: string) =>
        run((c) =>
          Effect.flatMap(c.resolve({ postCode: "0000ZZ", houseNumber: 1 }), (home) =>
            Effect.map(c.pickups(home, { from: d(from), to: d(to) }), (all) => Arr.dedupe(Arr.map(all, (p) => PickupType.key(p.type))))))
      yield* at("2027-01-02T10:00:00Z") // both windows are stored: the old collector's own days, the new one's after them
      assert.isTrue(Arr.some(yield* types("2027-01-01", "2027-01-31"), (key) => key !== "PAPER"))
      yield* at("2027-01-03T20:00:00Z") // the old collector's last day: its window, read again, is the newest in the store
      assert.isTrue(Arr.some(yield* types("2027-01-01", "2027-01-03"), (key) => key !== "PAPER"))
      const asked = (yield* before.calls).schedules

      yield* at("2027-01-03T23:30:00Z") // 00:30 on 4 January in Amsterdam: the new collector answers, read afresh
      assert.deepStrictEqual(yield* january, ["PAPER"])

      yield* after.setDown(true)
      yield* at("2027-01-04T12:00:00Z") // past fresh: the new collector's window is served stale
      assert.deepStrictEqual(yield* january, ["PAPER"])

      yield* at("2027-01-12T12:00:00Z") // past stale: an outage, never the old collector's days
      const down = yield* Effect.exit(january)
      assert.isTrue(Exit.isFailure(down), "the new collector down, its window too old: the question fails")
      assert.strictEqual((yield* before.calls).schedules, asked, "the old collector, or its stored window, is never asked again")
    }).pipe(Effect.scoped))

  it.effect("a refresh of the old collector's window set off on its last day and run after the switch is never shown", () =>
    Effect.gen(function*() {
      const queued = yield* Ref.make<ReadonlyArray<Effect.Effect<void>>>([])
      const { before, run, january } = yield* switchingWith({
        refreshAfter: Duration.hours(6),
        defer: (work) => Ref.update(queued, (all) => [...all, work])
      })
      const drain: Effect.Effect<void> = Effect.flatMap(Ref.getAndSet(queued, []), (work) =>
        Arr.isReadonlyArrayNonEmpty(work) ? Effect.andThen(Effect.forEach(work, (w) => w, { discard: true }), Effect.suspend(() => drain)) : Effect.void)
      const lastDay = run((c) =>
        Effect.flatMap(c.resolve({ postCode: "0000ZZ", houseNumber: 1 }), (home) => c.pickups(home, { from: d("2027-01-01"), to: d("2027-01-03") })))

      yield* at("2027-01-03T08:00:00Z") // the old collector's last day: its window is read and stored
      yield* lastDay
      yield* drain
      yield* at("2027-01-03T15:00:00Z") // 7 hours on: still fresh, so answered from the store, and a refresh is set off
      yield* lastDay
      const asked = (yield* before.calls).schedules

      yield* at("2027-01-03T23:30:00Z") // 00:30 on 4 January in Amsterdam: the refresh runs only now, after the switch
      yield* drain
      assert.strictEqual((yield* before.calls).schedules, asked + 1, "the refresh read the old collector once")
      assert.deepStrictEqual(yield* january, ["PAPER"], "only the new collector's days")
      yield* drain
      yield* at("2027-01-04T09:00:00Z")
      assert.deepStrictEqual(yield* january, ["PAPER"])
      yield* drain
      assert.strictEqual((yield* before.calls).schedules, asked + 1, "and the old collector is not asked again")
    }).pipe(Effect.scoped))
})

describe("a switch on 1 January whose new collector does not list the home yet", () => {
  /**
   * The old collector collects through 31 December and still lists the home; the new one starts on 1 January and
   * lists it only from 00:10. A question at 23:30 on 31 December reaches the new collector's days and stores its
   * "not found" (an hour today). Until that hour is over the home may read "not found" or the new collector's days,
   * never the old collector's.
   */
  const missing = Effect.gen(function*() {
    const before = yield* Testing.makeFake({
      id: "old",
      name: "Old Collector",
      entries: Arr.map(Testing.sampleEntries, (entry) => ({ ...entry, schedules: [{ type: PickupType.Grey, dates: Testing.every("2026-12-03", 7, "2027-06-24") }] })),
      coverage: { served: [muni], excluded: [], handovers: [{ municipality: muni, lastDay: d("2026-12-31"), to: "New Collector" }] }
    })
    const after = yield* Testing.makeFake({
      id: "new",
      name: "New Collector",
      entries: [],
      coverage: { served: [muni], excluded: [], starts: [{ municipality: muni, firstDay: d("2027-01-01") }] }
    })
    const calendar = yield* Layer.build(
      Calendar.layerOf(after, before).pipe(
        Layer.provide(ResponseCache.layer({ secret })),
        Layer.provide(Testing.layerLocator()),
        Layer.provide(KVS.layerMemory)
      )
    )
    /** Who answers for 31 December to 7 January, and with what, or the failure's tag. */
    const asked = Effect.provide(
      Effect.flatMap(Effect.service(Calendar.Calendar), (c) =>
        Effect.flatMap(c.resolve({ postCode: "0000ZZ", houseNumber: 1 }), (home) =>
          Effect.map(c.answer(home, { from: d("2026-12-31"), to: d("2027-01-07") }), (answer) => ({
            collector: home.collector.id,
            pickups: Arr.map(answer.pickups, (p) => `${p.date} ${PickupType.key(p.type)}`),
            gaps: Arr.map(answer.gaps, (g) => g._tag)
          })))).pipe(Effect.catchTag("AddressNotFound", (e) => Effect.succeed(e._tag))),
      calendar
    )
    return { before, after, asked }
  })

  it.effect("after midnight the home is 'not found' for at most an hour, then the new collector's, and never the old collector's", () =>
    Effect.gen(function*() {
      const { before, after, asked } = yield* missing
      yield* at("2026-12-31T22:30:00Z") // 23:30 on 31 December in Amsterdam
      assert.deepStrictEqual(yield* asked, { collector: "old", pickups: ["2026-12-31 GREY"], gaps: ["NotFoundAtNext"] })
      const oldLookups = (yield* before.calls).findAddresses

      yield* after.setEntries(Arr.map(Testing.sampleEntries, (entry) => ({ ...entry, schedules: [{ type: PickupType.Paper, dates: Testing.every("2026-12-07", 7, "2027-06-28") }] })))
      const theNew = JSON.stringify({ collector: "new", pickups: ["2027-01-04 PAPER"], gaps: ["BeforeStart"] })
      yield* at("2026-12-31T23:10:00Z") // 00:10 on 1 January: the new collector's "not found" from 23:30 may still be stored
      const early = yield* asked
      assert.isTrue(early === "AddressNotFound" || JSON.stringify(early) === theNew, `not found or the new collector's days, never the old collector's: ${JSON.stringify(early)}`)
      assert.strictEqual((yield* before.calls).findAddresses, oldLookups, "the old collector, which still lists the home, is not asked")

      yield* at("2026-12-31T23:31:00Z") // 00:31: the hour is over at the latest, and the new collector answers
      assert.strictEqual(JSON.stringify(yield* asked), theNew)
      assert.strictEqual((yield* before.calls).findAddresses, oldLookups)
    }).pipe(Effect.scoped))
})
