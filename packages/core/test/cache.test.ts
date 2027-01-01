/**
 * ResponseCache: repeated questions must not reach the collector, the store
 * must never learn an address, and an outage is bridged with recent data.
 * Runs the Calendar over the fake collector, counting its calls, with "now"
 * from TestClock and an in-memory KeyValueStore.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Arr from "effect/Array"
import * as Cause from "effect/Cause"
import * as Context from "effect/Context"
import * as DateTime from "effect/DateTime"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as KVS from "effect/persistence/KeyValueStore"
import * as Redacted from "effect/Redacted"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import * as Scheduler from "effect/Scheduler"
import { TestClock } from "effect/testing"
import * as Tracer from "effect/Tracer"
import { Aead, Mac, SecureRandom } from "effect/crypto"
import {
  Calendar,
  CallEvents,
  Collector,
  CollectorUnavailable,
  Locator,
  LocatorUnavailable,
  Municipality,
  outTheEveningBefore,
  PickupType,
  PlainDate,
  PostCode,
  ResponseCache,
  SealedStore,
  Testing,
  unresolvedSchedule
} from "../src/index.ts"

/** A second municipality, for a second collector. */
const elsewhere = Municipality.make("9998", "Andergemeente")

const secretOf = (text: string) => Redacted.make(SealedStore.CacheSecret.make(text))
const secret = secretOf("a-test-secret-that-is-long-enough-1234")

const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))

/** Runs `body` against a cached Calendar over `collector`, with the store visible too. */
const cached = <A, E>(
  collector: Collector.WasteCollector,
  body: Effect.Effect<A, E, Calendar.Calendar | KVS.KeyValueStore>,
  options: { readonly store?: Layer.Layer<KVS.KeyValueStore>; readonly secret?: typeof secret } = {}
) =>
  body.pipe(
    Effect.provide(
      Calendar.layerOf(collector).pipe(
        Layer.provide(ResponseCache.layer({ secret: options.secret ?? secret })),
        Layer.provide(Testing.layerLocator()),
        Layer.provideMerge(options.store ?? KVS.layerMemory)
      )
    )
  )

const ask = Effect.gen(function*() {
  const calendar = yield* Calendar.Calendar
  const home = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })
  return { calendar, home }
})

const onNewYear = Effect.gen(function*() {
  const { calendar, home } = yield* ask
  return Arr.map(yield* calendar.on(home, PlainDate.PlainDate.make("2027-01-02")), PickupType.key)
})

describe("ResponseCache", () => {
  it.effect("a late postcode load cannot overwrite the municipality cached by its replacement", () =>
    Effect.gen(function*() {
      const cache = yield* ResponseCache.ResponseCache
      const started = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()
      const calls = yield* Ref.make(0)
      const locator = cache.wrapLocator({
        name: "test",
        municipalities: () => Effect.gen(function*() {
          if ((yield* Ref.getAndUpdate(calls, (n) => n + 1)) > 0) return [elsewhere]
          yield* Deferred.succeed(started, undefined)
          yield* Deferred.await(release)
          return [Testing.testMunicipality]
        })
      })
      const ask = locator.municipalities(PostCode.make("0000ZZ"))
      const first = yield* Effect.forkChild(ask)
      yield* Deferred.await(started)
      yield* TestClock.adjust("30 seconds")
      assert.deepStrictEqual(yield* ask, [elsewhere])
      yield* Deferred.succeed(release, undefined)
      assert.deepStrictEqual(yield* Fiber.join(first), [Testing.testMunicipality])
      assert.deepStrictEqual(yield* ask, [elsewhere])
      assert.strictEqual(yield* Ref.get(calls), 2)
    }).pipe(Effect.provide(ResponseCache.layer({ secret })), Effect.provide(KVS.layerMemory)))

  it.effect("keeps the collector's put-out moment and instruction, cached or not", () =>
    Effect.gen(function*() {
      yield* at("2026-12-14T19:00:00Z")
      const bags = {
        type: PickupType.Grey,
        dates: [PlainDate.PlainDate.make("2026-12-15")] as const,
        putOut: { from: "SameDay" as const, instruction: "Tussen 06.00 en 07.30 uur" }
      }
      const fake = yield* Testing.makeFake({
        entries: [{ address: Testing.testAddress("1000000001", "1", null, null), schedules: [bags, { type: PickupType.Paper, dates: [PlainDate.PlainDate.make("2026-12-15")] }] }]
      })
      const seen = yield* cached(
        fake,
        Effect.gen(function*() {
          const { calendar, home } = yield* ask
          const first = yield* calendar.upcoming(home, { days: 7 })
          const second = yield* calendar.upcoming(home, { days: 7 })
          return [first, second]
        })
      )
      assert.deepStrictEqual(yield* fake.calls, { findAddresses: 1, schedules: 1 })
      for (const pickups of seen) {
        assert.deepStrictEqual(Arr.map(pickups, (p) => [PickupType.key(p.type), p.putOut, outTheEveningBefore(p)]), [
          ["GREY", bags.putOut, false],
          ["PAPER", undefined, true]
        ])
      }
    }))

  it.effect("answers every question about an address from one schedule request", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const fake = yield* Testing.makeFake()
      yield* cached(
        fake,
        Effect.gen(function*() {
          const { calendar, home } = yield* ask
          const again = yield* calendar.resolve({ postCode: "0000 zz", houseNumber: "1" })
          assert.strictEqual(again.address.id, home.address.id)
          const upcoming = yield* calendar.upcoming(home, { days: 14 })
          assert.deepStrictEqual(Arr.map(upcoming, (p) => p.date), ["2026-12-11", "2026-12-16", "2026-12-21"])
          assert.deepStrictEqual(Arr.map(yield* calendar.on(home, PlainDate.PlainDate.make("2027-01-02")), PickupType.key), ["GREY"])
          const tree = yield* calendar.next(home, PickupType.Tree)
          assert.deepStrictEqual(Option.map(tree, (p) => p.date), Option.some("2027-01-09"))
        })
      )
      assert.deepStrictEqual(yield* fake.calls, { findAddresses: 1, schedules: 1 })
    }))

  it.effect("cached answers equal uncached ones", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const fake = yield* Testing.makeFake()
      const upcoming = Effect.flatMap(ask, ({ calendar, home }) => calendar.upcoming(home, { days: 200 }))
      const uncached = yield* upcoming.pipe(
        Effect.provide(
          Calendar.layerOf(fake).pipe(Layer.provide(ResponseCache.layerNone), Layer.provide(Testing.layerLocator()))
        )
      )
      const [first, second] = yield* cached(fake, Effect.zip(upcoming, upcoming))
      assert.deepStrictEqual(first, uncached)
      assert.deepStrictEqual(second, uncached)
    }))

  it.effect("caches each query on its own, so every unit is still selected exactly", () =>
    Effect.gen(function*() {
      const fake = yield* Testing.makeFake()
      const result = yield* cached(
        fake,
        Effect.gen(function*() {
          const calendar = yield* Calendar.Calendar
          const one = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "A", addition: "1" })
          const two = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "A", addition: "2" })
          const ambiguous = yield* Effect.flip(calendar.resolve({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "A" }))
          const again = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "A", addition: "1" })
          return [one.address.id, two.address.id, ambiguous._tag, again.address.id]
        })
      )
      assert.deepStrictEqual(result, ["1000000002", "1000000003", "AmbiguousAddress", "1000000002"])
      // One lookup per distinct query; asking again is answered from the cache.
      assert.strictEqual((yield* fake.calls).findAddresses, 3)
    }))

  it.effect("refetches a schedule after 12 hours", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T08:00:00Z")
      const fake = yield* Testing.makeFake()
      yield* cached(
        fake,
        Effect.gen(function*() {
          const { calendar, home } = yield* ask
          yield* calendar.upcoming(home, { days: 7 })
          yield* TestClock.adjust("11 hours")
          yield* calendar.upcoming(home, { days: 7 })
          yield* TestClock.adjust("2 hours")
          yield* calendar.upcoming(home, { days: 7 })
        })
      )
      assert.strictEqual((yield* fake.calls).schedules, 2)
    }))

  it.effect("shows a day the collector moves within 12 hours of it publishing the change", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T08:00:00Z")
      const fake = yield* Testing.makeFake()
      const home = Arr.headNonEmpty(Testing.sampleEntries)
      // The collector moves the 2027-01-02 grey pickup (a holiday shift) to 2027-01-04.
      const moved = Arr.map(home.schedules, (s) =>
        PickupType.key(s.type) === "GREY"
          ? { ...s, dates: Arr.map(s.dates, (d) => d === "2027-01-02" ? PlainDate.PlainDate.make("2027-01-04") : d) }
          : s)
      const greyDays = yield* cached(
        fake,
        Effect.gen(function*() {
          const { calendar, home: at } = yield* ask
          const grey = calendar.upcoming(at, { days: 60, types: [PickupType.Grey] }).pipe(
            Effect.map(Arr.map((p): string => p.date))
          )
          const before = yield* grey
          yield* fake.setEntries([{ ...home, schedules: moved }, ...Arr.tailNonEmpty(Testing.sampleEntries)])
          yield* TestClock.adjust("11 hours")
          const cachedStill = yield* grey
          yield* TestClock.adjust("2 hours")
          return { before, cachedStill, after: yield* grey }
        })
      )
      assert.include(greyDays.before, "2027-01-02")
      assert.include(greyDays.cachedStill, "2027-01-02")
      assert.notInclude(greyDays.after, "2027-01-02")
      assert.include(greyDays.after, "2027-01-04")
    }))

  it.effect("refetches an address after 30 days", () =>
    Effect.gen(function*() {
      const fake = yield* Testing.makeFake()
      yield* cached(
        fake,
        Effect.gen(function*() {
          yield* ask
          yield* TestClock.adjust("29 days")
          yield* ask
          yield* TestClock.adjust("2 days")
          yield* ask
        })
      )
      assert.strictEqual((yield* fake.calls).findAddresses, 2)
    }))

  it.effect("remembers 'not found' for an hour", () =>
    Effect.gen(function*() {
      const fake = yield* Testing.makeFake()
      yield* cached(
        fake,
        Effect.gen(function*() {
          const calendar = yield* Calendar.Calendar
          const lookup = Effect.flip(calendar.resolve({ postCode: "0000ZZ", houseNumber: 999 }))
          assert.strictEqual((yield* lookup)._tag, "AddressNotFound")
          assert.strictEqual((yield* lookup)._tag, "AddressNotFound")
          yield* TestClock.adjust("61 minutes")
          assert.strictEqual((yield* lookup)._tag, "AddressNotFound")
        })
      )
      assert.strictEqual((yield* fake.calls).findAddresses, 2)
    }))

  it.effect("keeps units apart: a unit's 'not found' never answers for the bare number", () =>
    Effect.gen(function*() {
      const fake = yield* Testing.makeFake()
      // A collector that knows `0000ZZ 1` but not `0000ZZ 1-2`, the way MijnAfvalwijzer answers per unit.
      const perUnit: Collector.WasteCollector = {
        ...fake,
        findAddresses: (query) =>
          query.addition === undefined ? fake.findAddresses(query) : Effect.fail(Collector.notFoundFor(query))
      }
      yield* cached(
        perUnit,
        Effect.gen(function*() {
          const calendar = yield* Calendar.Calendar
          const unit = yield* Effect.flip(calendar.resolve({ postCode: "0000ZZ", houseNumber: 1, addition: "2" }))
          assert.strictEqual(unit._tag, "AddressNotFound")
          const home = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })
          assert.strictEqual(home.address.houseNumber, "1")
        })
      )
    }))

  it.effect("asks the collector directly, uncached, for a range outside the window", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const fake = yield* Testing.makeFake()
      yield* cached(
        fake,
        Effect.gen(function*() {
          const { calendar, home } = yield* ask
          const past = { from: PlainDate.PlainDate.make("2026-01-01"), to: PlainDate.PlainDate.make("2026-01-31") }
          yield* calendar.pickups(home, past)
          yield* calendar.pickups(home, past)
        })
      )
      assert.strictEqual((yield* fake.calls).schedules, 2)
    }))

  it.effect("keeps collectors apart: the same address id at two collectors is two entries", () =>
    Effect.gen(function*() {
      const a = yield* Testing.makeFake({ id: "a" })
      const b = yield* Testing.makeFake({ id: "b", coverage: { served: [elsewhere], excluded: [] } })
      const keys = yield* Effect.gen(function*() {
        const calendar = yield* Calendar.Calendar
        const home = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })
        yield* calendar.upcoming(home, { days: 7 })
        // Same id, other collector: must not be answered from a's entry.
        yield* calendar.upcoming({ ...home, collector: { id: "b", name: "b" } }, { days: 7 })
        return yield* Effect.flatMap(Effect.service(KVS.KeyValueStore), (store) => store.keys)
      }).pipe(
        Effect.provide(
          Calendar.layerOf(a, b).pipe(
            Layer.provide(ResponseCache.layer({ secret })),
            Layer.provide(Testing.layerLocator()),
            Layer.provideMerge(KVS.layerMemory)
          )
        )
      )
      assert.strictEqual((yield* a.calls).schedules, 1)
      assert.strictEqual((yield* b.calls).schedules, 1)
      assert.strictEqual(keys.length, 4, "one municipality entry, one address entry and two schedule entries")
    }))
})

describe("ResponseCache is transparent for addresses, unit by unit", () => {
  const query = Schema.Struct({
    houseNumber: Schema.Literals([1, 2]),
    houseLetter: Schema.UndefinedOr(Schema.Literals(["A"])),
    addition: Schema.UndefinedOr(Schema.Literals(["1", "2"]))
  })

  it.effect.prop(
    "for any sequence of questions, each is answered as an uncached Calendar answers it",
    { queries: Schema.Array(query).check(Schema.isMaxLength(6)) },
    ({ queries }) =>
      Effect.gen(function*() {
        const fake = yield* Testing.makeFake()
        // A collector that answers per unit, the way MijnAfvalwijzer does: it knows the bare numbers, no unit.
        const perUnit: Collector.WasteCollector = {
          ...fake,
          findAddresses: (q) => q.addition === undefined ? fake.findAddresses(q) : Effect.fail(Collector.notFoundFor(q))
        }
        // Every question is followed by the same number without its addition, so a unit's answer is always
        // followed by a question it must not answer.
        const asked = Arr.flatMap(queries, (q) => [q, { ...q, addition: undefined }])
        const outcomes = Effect.flatMap(Effect.service(Calendar.Calendar), (calendar) =>
          Effect.forEach(asked, (q) =>
            calendar.resolve({ postCode: "0000ZZ", ...q }).pipe(
              Effect.match({ onFailure: (error): string => error._tag, onSuccess: (home): string => home.address.id })
            )))
        const uncached = yield* outcomes.pipe(
          Effect.provide(Calendar.layerOf(perUnit).pipe(Layer.provide(ResponseCache.layerNone), Layer.provide(Testing.layerLocator())))
        )
        assert.deepStrictEqual(yield* cached(perUnit, outcomes), uncached)
      }),
    { arbitrary: { runs: 15 } }
  )
})

describe("ResponseCache with several collectors", () => {
  it.effect("one collector's 'not found' never answers for another, on the first ask or from the cache", () =>
    Effect.gen(function*() {
      const first = yield* Testing.makeFake({ id: "first", entries: [Arr.headNonEmpty(Testing.sampleEntries)] })
      const second = yield* Testing.makeFake({
        id: "second",
        entries: [Arr.lastNonEmpty(Testing.sampleEntries)],
        coverage: { served: [elsewhere], excluded: [] }
      })
      const resolveTwoB = Effect.gen(function*() {
        const calendar = yield* Calendar.Calendar
        return yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "B" })
      })
      const [once, twice] = yield* Effect.zip(resolveTwoB, resolveTwoB).pipe(
        Effect.provide(
          Calendar.layerOf(first, second).pipe(
            Layer.provide(ResponseCache.layer({ secret })),
            // A postcode on a municipal border: both collectors may serve it.
            Layer.provide(Testing.layerLocator({ "0000ZZ": [Testing.testMunicipality, elsewhere] })),
            Layer.provide(KVS.layerMemory)
          )
        )
      )
      assert.strictEqual(once.collector.id, "second")
      assert.strictEqual(twice.collector.id, "second")
      assert.deepStrictEqual(
        [(yield* first.calls).findAddresses, (yield* second.calls).findAddresses],
        [1, 1],
        "the second ask is answered from both caches"
      )
    }))
})

describe("ResponseCache privacy", () => {
  it.effect("stores no postcode, house number, street, address id or dates in keys or values", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const stored = yield* cached(
        yield* Testing.makeFake(),
        Effect.gen(function*() {
          const { calendar, home } = yield* ask
          yield* calendar.upcoming(home, { days: 14 })
          yield* Effect.flip(calendar.resolve({ postCode: "0000ZZ", houseNumber: 999 }))
          const store = yield* KVS.KeyValueStore
          return yield* Effect.forEach(yield* store.keys, (key) => Effect.map(store.get(key), (value) => [key, value ?? ""] as const))
        })
      )
      assert.strictEqual(stored.length, 4, "one municipality, two addresses and one schedule")
      for (const [key, value] of stored) {
        assert.match(key, /^kliko:v3:[0-9a-f]{64}$/)
        for (const plain of ["0000ZZ", "0000zz", "Teststraat", "Testdorp", "Testgemeente", "9999", "1000000001", "GREY", "2026-12", "fake"]) {
          assert.notInclude(key, plain)
          assert.notInclude(value, plain)
        }
      }
    }))

  it.effect("an entry sealed under another secret is a miss, not an error", () =>
    Effect.gen(function*() {
      const fake = yield* Testing.makeFake()
      const store = yield* Layer.build(KVS.layerMemory).pipe(Effect.map((context) => Layer.succeedContext(context)))
      const other = secretOf("other-secret-other-secret-other-secret")
      yield* cached(fake, ask, { store })
      yield* cached(fake, ask, { store, secret: other })
      assert.strictEqual((yield* fake.calls).findAddresses, 2, "the second secret cannot read the first's entries")
      // Tamper: move every sealed value to another key, so the second secret
      // finds values sealed for other keys (some by the first secret).
      yield* cached(
        fake,
        Effect.gen(function*() {
          const kv = yield* KVS.KeyValueStore
          const keys = yield* kv.keys
          const values = yield* Effect.forEach(keys, (key) => kv.get(key))
          yield* Effect.forEach(keys, (key, i) => {
            const value = values[(i + 1) % values.length]
            return value === undefined ? Effect.void : kv.set(key, value)
          })
        }),
        { store }
      )
      const again = yield* cached(fake, ask, { store, secret: other })
      assert.strictEqual(again.home.address.id, "1000000001")
      assert.strictEqual((yield* fake.calls).findAddresses, 3, "the tampered entry did not open, so it was a miss")
    }).pipe(Effect.scoped))

  it.effect("refuses a secret shorter than 32 characters", () =>
    Effect.gen(function*() {
      const decode = Schema.decodeUnknownExit(SealedStore.RedactedCacheSecret)
      const short = decode("short-but-secret-xyz")
      assert.isTrue(Exit.isFailure(short))
      assert.notInclude(String(short), "short-but-secret-xyz", "the error never echoes the secret")
      assert.isTrue(Exit.isSuccess(decode("x".repeat(SealedStore.MIN_SECRET_LENGTH))))
    }))
})

describe("ResponseCache across New Year", () => {
  it.effect("reads a window from last year again at midnight, and a window from this year not before it is stale", () =>
    Effect.gen(function*() {
      yield* at("2026-12-31T13:00:00Z")
      const fake = yield* Testing.makeFake()
      yield* cached(
        fake,
        Effect.gen(function*() {
          const { calendar, home } = yield* ask
          yield* calendar.upcoming(home, { days: 7 })
          const reads = () => Effect.map(fake.calls, (calls) => calls.schedules)
          const before = yield* reads()
          yield* at("2026-12-31T22:59:00Z") // 23:59 in Amsterdam
          yield* calendar.upcoming(home, { days: 7 })
          assert.strictEqual(yield* reads(), before, "the same year: served from the store")
          yield* at("2026-12-31T23:01:00Z") // 00:01 on 1 January
          yield* calendar.upcoming(home, { days: 7 })
          assert.strictEqual(yield* reads(), before + 1, "a new year: read again")
          yield* at("2027-01-01T10:00:00Z")
          yield* calendar.upcoming(home, { days: 7 })
          assert.strictEqual(yield* reads(), before + 1, "then served from the store again")
        })
      )
    }))

  it.effect("keeps a window fresh across an ordinary midnight", () =>
    Effect.gen(function*() {
      yield* at("2026-12-29T13:00:00Z")
      const fake = yield* Testing.makeFake()
      yield* cached(
        fake,
        Effect.gen(function*() {
          const { calendar, home } = yield* ask
          yield* calendar.upcoming(home, { days: 7 })
          const before = (yield* fake.calls).schedules
          yield* at("2026-12-29T23:01:00Z") // 00:01 on 30 December in Amsterdam, ten hours after the read
          yield* calendar.upcoming(home, { days: 7 })
          assert.strictEqual((yield* fake.calls).schedules, before)
        })
      )
    }))

  /**
   * A collector that cuts its answer at the end of the year it is asked in (as Reinis without a stated end), on a
   * calendar with a store. Its read number `hang` (the first by default) signals `begun` and hangs until `release`;
   * the next signals `second`.
   */
  const yearlyCalendar = (hang = 0) => Effect.gen(function*() {
    const fake = yield* Testing.makeFake()
    const begun = yield* Deferred.make<void>()
    const second = yield* Deferred.make<void>()
    const release = yield* Deferred.make<void>()
    const calls = yield* Ref.make(0)
    const yearly: Collector.WasteCollector = {
      ...fake,
      schedules: (query) =>
        Effect.gen(function*() {
          const end = `${PlainDate.toParts(yield* PlainDate.today()).year}-12-31`
          const n = yield* Ref.getAndUpdate(calls, (k) => k + 1)
          if (n === hang) yield* Effect.andThen(Deferred.succeed(begun, undefined), Deferred.await(release))
          if (n === hang + 1) yield* Deferred.succeed(second, undefined)
          const all = yield* fake.schedules(query)
          return Arr.map(all, (s) => ({ ...s, dates: Arr.filter(s.dates, (d) => d <= end) }))
        })
    }
    const calendar = yield* Layer.build(
      Calendar.layerOf(yearly).pipe(
        Layer.provide(ResponseCache.layer({ secret })),
        Layer.provide(Testing.layerLocator()),
        Layer.provide(KVS.layerMemory)
      )
    )
    const { home } = yield* Effect.provide(ask, calendar)
    const onDay = (day: string) =>
      Effect.provide(Effect.flatMap(Effect.service(Calendar.Calendar), (c) => c.on(home, PlainDate.PlainDate.make(day))), calendar)
    // A waiter looks every 10 ms of the test clock; the sealed store takes real time.
    const settle = <A, E>(fiber: Fiber.Fiber<A, E>) =>
      Effect.raceFirst(Fiber.join(fiber), Effect.forever(Effect.andThen(TestClock.adjust("10 millis"), TestClock.withLive(Effect.sleep("5 millis")))))
    /**
     * Asks about `day` at 23:59:50 on 31 December (a read that hangs), then at 00:00:05 on 1 January while it is in
     * flight. Once the second question has read on its own and been answered, the first read is let go, so it ends
     * last; a second question that joined the first read instead is answered only after it is let go (after a second
     * of real time). Returns both answers and how many reads the collector served.
     */
    const acrossMidnight = (day: string) =>
      Effect.gen(function*() {
        yield* at("2026-12-31T22:59:50Z")
        const before = yield* Effect.forkChild(onDay(day))
        yield* Deferred.await(begun)
        yield* at("2026-12-31T23:00:05Z")
        const after = yield* Effect.forkChild(onDay(day))
        const ownRead = yield* Effect.raceFirst(Effect.as(Deferred.await(second), true), Effect.as(TestClock.withLive(Effect.sleep("1 second")), false))
        const later = ownRead ? yield* settle(after) : []
        yield* Deferred.succeed(release, undefined)
        const earlier = yield* settle(before)
        if (!ownRead) return { later: yield* settle(after), earlier, reads: yield* Ref.get(calls) }
        return { later, earlier, reads: yield* Ref.get(calls) }
      })
    const knownUntil = Effect.provide(Effect.flatMap(Effect.service(Calendar.Calendar), (c) => c.knownUntil(home)), calendar)
    /** Asks `knownUntil` at 23:59:50 on 31 December, a read that hangs; lets it go at 00:00:05 on 1 January, when it ends. */
    const crossing = Effect.gen(function*() {
      yield* at("2026-12-31T22:59:50Z")
      const before = yield* Effect.forkChild(knownUntil)
      yield* Deferred.await(begun)
      yield* at("2026-12-31T23:00:05Z")
      yield* Deferred.succeed(release, undefined)
      return yield* settle(before)
    })
    return { fake, onDay, acrossMidnight, knownUntil, crossing }
  })

  it.effect("a question just after midnight never takes a shared read begun before it", () =>
    Effect.gen(function*() {
      yield* at("2026-12-31T22:59:50Z")
      const { acrossMidnight } = yield* yearlyCalendar()
      const { later, earlier, reads } = yield* acrossMidnight("2027-01-02")
      assert.deepStrictEqual(Arr.map(later, PickupType.key), ["GREY"])
      assert.deepStrictEqual(earlier, [], "the read begun on 31 December lists no January day")
      assert.strictEqual(reads, 2, "the question after midnight read on its own")
    }).pipe(Effect.scoped))

  it.effect("a read begun before midnight that ends after a later one never replaces it, so an outage serves the later one", () =>
    Effect.gen(function*() {
      yield* at("2026-12-31T22:59:50Z")
      const { fake, onDay, acrossMidnight } = yield* yearlyCalendar()
      const { earlier } = yield* acrossMidnight("2027-01-02")
      assert.deepStrictEqual(earlier, [], "the read begun on 31 December ended last")
      yield* fake.setDown(true)
      yield* at("2027-01-02T06:00:00Z") // past fresh: read again, refused, served stale
      assert.deepStrictEqual(Arr.map(yield* onDay("2027-01-02"), PickupType.key), ["GREY"])
    }).pipe(Effect.scoped))

  it.effect("a read begun before midnight that ends after it, with no later read, is stored and served in an outage", () =>
    Effect.gen(function*() {
      yield* at("2026-12-31T22:59:50Z")
      const { fake, knownUntil, crossing } = yield* yearlyCalendar()
      yield* crossing
      yield* fake.setDown(true)
      yield* at("2027-01-01T06:00:00Z") // a window from last year: read again, refused, served stale
      assert.isTrue(Exit.isSuccess(yield* Effect.exit(knownUntil)), "the 2026 window is all there is, and it is served")
    }).pipe(Effect.scoped))

  it.effect("a read begun before midnight that ends after it replaces an older window from the same year", () =>
    Effect.gen(function*() {
      yield* at("2026-12-30T10:00:00Z")
      const { fake, knownUntil, crossing } = yield* yearlyCalendar(1)
      yield* knownUntil // stored at 10:00 on 30 December
      yield* crossing // past fresh: read again at 23:59:50 on 31 December, ending after midnight
      yield* fake.setDown(true)
      // 7 days and 13 hours after the window from 30 December (past the stale limit), 6 days after the crossing read.
      yield* at("2027-01-06T23:00:00Z")
      assert.isTrue(Exit.isSuccess(yield* Effect.exit(knownUntil)), "the crossing read's window is the one stored")
    }).pipe(Effect.scoped))
})

describe("ResponseCache across New Year, for every instant", () => {
  const between = (minimum: number, maximum: number) => Schema.Int.check(Schema.isBetween({ minimum, maximum }))
  const minute = 60_000
  /** New Year's midnight in Amsterdam (23:00 UTC on 31 December, winter time), as epoch milliseconds. */
  const newYear = (year: number) => DateTime.toEpochMillis(DateTime.makeUnsafe(`${year - 1}-12-31T23:00:00Z`))
  const home = (schedules: Testing.FakeEntry["schedules"]) => [{ address: Testing.testAddress("1000000001", "1", null, null), schedules }]

  it.effect.prop(
    "a window read a moment ago is read again exactly when New Year's midnight in Amsterdam lies between",
    {
      year: between(2026, 2035),
      // From three hours before midnight to an hour after it: 23:30 UTC on 31 December is already the new year.
      first: between(-180, 60),
      gap: between(1, 179)
    },
    ({ first, gap, year }) =>
      Effect.gen(function*() {
        const t1 = newYear(year) + first * minute
        yield* TestClock.setTime(t1)
        const start = PlainDate.toEpochDay(PlainDate.PlainDate.make(`${year - 1}-11-01`))
        const dates = Arr.map(Arr.range(0, 60), (week) => PlainDate.fromEpochDay(start + 7 * week))
        const fake = yield* Testing.makeFake({ entries: home([{ type: PickupType.Grey, dates }]) })
        const reads = yield* cached(
          fake,
          Effect.gen(function*() {
            const { calendar, home } = yield* ask
            yield* calendar.upcoming(home, { days: 7 })
            const before = (yield* fake.calls).schedules
            yield* TestClock.setTime(t1 + gap * minute)
            yield* calendar.upcoming(home, { days: 7 })
            return (yield* fake.calls).schedules - before
          })
        )
        const crossed = first < 0 && first + gap >= 0
        assert.strictEqual(reads, crossed ? 1 : 0, crossed ? "a new year: read again" : "the same year, under 12 hours: fresh")
      }),
    // 3.3 s on a slow CI run, about 1.4 s on a fast one: CI runs differ up to 4x, so its own limit.
    { arbitrary: { runs: 60 }, timeout: 15_000 }
  )

  it.effect.prop(
    "a question after midnight never joins a read begun before it, and whichever ends last, the window kept is the later read's",
    {
      year: between(2026, 2035),
      // Both reads within an InFlight deadline (30 s) of each other, so the earlier one is still current and writes.
      ahead: between(1, 29_000),
      after: between(0, 28_998),
      order: Schema.Literals(["earlier ends first", "later ends first"])
    },
    ({ after, ahead, order, year }) =>
      Effect.gen(function*() {
        const midnight = newYear(year)
        const behind = after % (30_000 - ahead)
        const day = PlainDate.PlainDate.make(`${year}-01-02`)
        const fake = yield* Testing.makeFake({ entries: home([{ type: PickupType.Grey, dates: [day] }]) })
        const latch = Deferred.make<void>()
        const [begunA, releaseA, begunB, releaseB] = yield* Effect.all([latch, latch, latch, latch])
        const calls = yield* Ref.make(0)
        // Cuts its answer at the end of the year it is asked in, as Reinis does: a read begun on 31 December lists
        // no January day. Read A hangs until let go; read B too, when the earlier read is to end first.
        const yearly: Collector.WasteCollector = {
          ...fake,
          schedules: (query) =>
            Effect.gen(function*() {
              const end = `${PlainDate.toParts(yield* PlainDate.today()).year}-12-31`
              const n = yield* Ref.getAndUpdate(calls, (k) => k + 1)
              if (n === 0) yield* Effect.andThen(Deferred.succeed(begunA, undefined), Deferred.await(releaseA))
              if (n === 1) {
                yield* Deferred.succeed(begunB, undefined)
                if (order === "earlier ends first") yield* Deferred.await(releaseB)
              }
              const all = yield* fake.schedules(query)
              return Arr.map(all, (s) => ({ ...s, dates: Arr.filter(s.dates, (d) => d <= end) }))
            })
        }
        yield* TestClock.setTime(midnight - ahead - minute)
        const calendar = yield* Layer.build(
          Calendar.layerOf(yearly).pipe(
            Layer.provide(ResponseCache.layer({ secret })),
            Layer.provide(Testing.layerLocator()),
            Layer.provide(KVS.layerMemory)
          )
        )
        const { home: located } = yield* Effect.provide(ask, calendar)
        const onDay = Effect.provide(
          Effect.flatMap(Effect.service(Calendar.Calendar), (c) => Effect.map(c.on(located, day), Arr.map(PickupType.key))),
          calendar
        )
        // A waiter looks every 10 ms of the test clock; the sealed store takes real time.
        const settle = <A, E>(fiber: Fiber.Fiber<A, E>) =>
          Effect.raceFirst(Fiber.join(fiber), Effect.forever(Effect.andThen(TestClock.adjust("10 millis"), TestClock.withLive(Effect.sleep("5 millis")))))

        yield* TestClock.setTime(midnight - ahead)
        const earlier = yield* Effect.forkChild(onDay)
        yield* Deferred.await(begunA)
        yield* TestClock.setTime(midnight + behind)
        const later = yield* Effect.forkChild(onDay)
        // Until it reaches the collector itself, or ends: a question that joined the earlier read waits on it in
        // steps of the test clock, and gives up at the InFlight deadline (30 s) without a call of its own.
        yield* Effect.raceFirst(
          Deferred.await(begunB),
          Effect.raceFirst(
            Effect.asVoid(Fiber.await(later)),
            Effect.forever(Effect.andThen(TestClock.adjust("1 second"), TestClock.withLive(Effect.sleep("5 millis"))))
          )
        )
        assert.strictEqual(yield* Ref.get(calls), 2, "the question after midnight read on its own")
        const answers = order === "later ends first"
          ? yield* Effect.gen(function*() {
            const b = yield* settle(later)
            yield* Deferred.succeed(releaseA, undefined)
            return { a: yield* settle(earlier), b }
          })
          : yield* Effect.gen(function*() {
            yield* Deferred.succeed(releaseA, undefined)
            const a = yield* settle(earlier)
            yield* Deferred.succeed(releaseB, undefined)
            return { a, b: yield* settle(later) }
          })
        assert.deepStrictEqual(answers, { a: [], b: ["GREY"] }, "each question has its own read's answer")
        assert.strictEqual(yield* Ref.get(calls), 2)
        // Past fresh and the collector down: the stored window is served stale, and it is the later read's.
        yield* fake.setDown(true)
        yield* TestClock.setTime(midnight + behind + 13 * 60 * minute)
        assert.deepStrictEqual(yield* onDay, ["GREY"], "the window kept is the one read after midnight")
      }).pipe(Effect.scoped),
    { arbitrary: { runs: 12 } }
  )
})

describe("ResponseCache under failure", () => {
  it.effect("serves a window fetched in late December through New Year, though the far end moved past it", () =>
    Effect.gen(function*() {
      yield* at("2026-12-30T12:00:00Z")
      const fake = yield* Testing.makeFake()
      yield* cached(
        fake,
        Effect.gen(function*() {
          const { calendar, home } = yield* ask
          assert.deepStrictEqual(yield* onNewYear, ["GREY"])
          yield* calendar.knownUntil(home)
          yield* fake.setDown(true)
          yield* at("2026-12-31T06:00:00Z")
          assert.deepStrictEqual(yield* onNewYear, ["GREY"], "the day the question outgrows the window")
          assert.isTrue(Exit.isSuccess(yield* Effect.exit(calendar.knownUntil(home))))
          yield* at("2027-01-03T06:00:00Z")
          assert.deepStrictEqual(yield* onNewYear, ["GREY"], "still inside the stale limit")
          assert.isTrue(Exit.isSuccess(yield* Effect.exit(calendar.knownUntil(home))))
        })
      )
    }))

  it.effect("serves a window exactly 8 days short of the far end until it is 7 days and 12 hours old", () =>
    Effect.gen(function*() {
      yield* at("2026-12-30T22:30:00Z")
      const fake = yield* Testing.makeFake()
      yield* cached(
        fake,
        Effect.gen(function*() {
          const { calendar, home } = yield* ask
          yield* calendar.knownUntil(home)
          yield* fake.setDown(true)
          yield* at("2027-01-07T10:00:00Z")
          assert.isTrue(Exit.isSuccess(yield* Effect.exit(calendar.knownUntil(home))))
          yield* at("2027-01-07T11:00:00Z")
          assert.strictEqual((yield* Effect.flip(calendar.knownUntil(home)))._tag, "CollectorUnavailable")
        })
      )
    }))

  it.effect("asks a down collector once per call when the window is served stale", () =>
    Effect.gen(function*() {
      yield* at("2026-12-30T12:00:00Z")
      const fake = yield* Testing.makeFake()
      yield* cached(
        fake,
        Effect.gen(function*() {
          const { calendar, home } = yield* ask
          yield* calendar.knownUntil(home)
          yield* fake.setDown(true)
          yield* at("2026-12-31T06:00:00Z")
          const before = (yield* fake.calls).schedules
          const exit = yield* Effect.exit(
            ResponseCache.perRequest(
              Effect.all([calendar.upcoming(home, { days: 7 }), calendar.knownUntil(home), calendar.unresolved(home)])
            )
          )
          assert.isTrue(Exit.isSuccess(exit))
          assert.strictEqual((yield* fake.calls).schedules - before, 1)
        })
      )
    }))

  it.effect("serves stale data during an outage, then gives up after 7 days", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T08:00:00Z")
      const fake = yield* Testing.makeFake()
      yield* cached(
        fake,
        Effect.gen(function*() {
          assert.deepStrictEqual(yield* onNewYear, ["GREY"])
          yield* fake.setDown(true)
          yield* TestClock.adjust("1 day")
          assert.deepStrictEqual(yield* onNewYear, ["GREY"], "stale but served")
          yield* TestClock.adjust("7 days")
          assert.strictEqual((yield* Effect.flip(onNewYear))._tag, "CollectorUnavailable")
          yield* fake.setDown(false)
          assert.deepStrictEqual(yield* onNewYear, ["GREY"])
        })
      )
    }))

  it.effect("serves a stale address during an outage", () =>
    Effect.gen(function*() {
      const fake = yield* Testing.makeFake()
      yield* cached(
        fake,
        Effect.gen(function*() {
          const { home } = yield* ask
          yield* TestClock.adjust("31 days")
          yield* fake.setDown(true)
          assert.strictEqual((yield* ask).home.address.id, home.address.id)
          yield* TestClock.adjust("8 days")
          assert.strictEqual((yield* Effect.flip(ask))._tag, "CollectorUnavailable")
        })
      )
    }))

  it.effect("does not serve stale data when the failure is not an outage", () =>
    Effect.gen(function*() {
      const fake = yield* Testing.makeFake()
      const broken: Collector.WasteCollector = {
        ...fake,
        findAddresses: (query) =>
          Effect.flatMap(fake.calls, (calls) =>
            calls.findAddresses === 0
              ? fake.findAddresses(query)
              : Effect.fail(new CollectorUnavailable({ collector: fake.name, transient: false, reason: "refused", detail: "rejected" })))
      }
      yield* cached(
        broken,
        Effect.gen(function*() {
          yield* ask
          yield* TestClock.adjust("31 days")
          assert.strictEqual((yield* Effect.flip(ask))._tag, "CollectorUnavailable")
        })
      )
    }))

  it.effect("treats an unreadable entry as a miss", () =>
    Effect.gen(function*() {
      const garbage = Layer.succeed(KVS.KeyValueStore, KVS.makeStringOnly({
        get: () => Effect.succeed("{not json"),
        set: () => Effect.void,
        remove: () => Effect.void,
        clear: Effect.void,
        size: Effect.succeed(0),
        keys: Effect.succeed([])
      }))
      const fake = yield* Testing.makeFake()
      const { home } = yield* cached(fake, ask, { store: garbage })
      assert.strictEqual(home.address.id, "1000000001")
    }))

  it.effect("keeps answering when the store fails", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const fail = Effect.fail(new KVS.KeyValueStoreError({ method: "get", key: "x", message: "KV unavailable" }))
      const broken = Layer.succeed(KVS.KeyValueStore, KVS.makeStringOnly({
        get: () => fail,
        set: () => fail,
        remove: () => fail,
        clear: fail,
        size: fail,
        keys: fail
      }))
      const pickups = yield* cached(
        yield* Testing.makeFake(),
        Effect.flatMap(ask, ({ calendar, home }) => calendar.upcoming(home, { days: 14 })),
        { store: broken }
      )
      assert.strictEqual(pickups.length, 3)
    }))
})

describe("ResponseCache under failure, for every fetch day", () => {
  const between = (minimum: number, maximum: number) => Schema.Int.check(Schema.isBetween({ minimum, maximum }))
  const hour = 3_600_000
  const staleLimit = 12 * hour + 7 * 24 * hour
  // Every day from 20 to 31 December: the window fetched then is cut to the end of next year, short of later questions.
  const lateDecember = Arr.flatMap(Arr.range(2025, 2030), (year) =>
    Arr.map(Arr.range(20, 31), (day) => PlainDate.toEpochDay(PlainDate.PlainDate.make(`${year}-12-${day}`))))

  it.effect.prop(
    "a window fetched on any day is served through an outage until it is 7 days and 12 hours old, asking once per call",
    {
      fetchDay: Schema.Union([between(20_000, 22_000), Schema.Literals(lateDecember)]),
      minute: between(0, 1439),
      into: Schema.Union([between(0, staleLimit), Schema.Literals([0, 12 * hour, staleLimit])])
    },
    ({ fetchDay, into, minute }) =>
      Effect.gen(function*() {
        const fetchedAt = fetchDay * 86_400_000 + minute * 60_000
        yield* TestClock.setTime(fetchedAt)
        const dates = Arr.map(Arr.range(-10, 60), (week) => PlainDate.fromEpochDay(fetchDay + 7 * week))
        const fake = yield* Testing.makeFake({
          entries: [{ address: Testing.testAddress("1000000001", "1", null, null), schedules: [{ type: PickupType.Grey, dates }] }]
        })
        yield* cached(
          fake,
          Effect.gen(function*() {
            const { calendar, home } = yield* ask
            yield* calendar.knownUntil(home)
            yield* fake.setDown(true)
            yield* TestClock.setTime(fetchedAt + into)
            const today = yield* PlainDate.today()
            const next = Option.getOrThrow(Arr.findFirst(dates, (d) => d >= today))
            const before = (yield* fake.calls).schedules
            // A narrow question first, then knownUntil, which asks up to a year and a day ahead of today: past a
            // late-December window's end.
            const exit = yield* Effect.exit(
              ResponseCache.perRequest(Effect.all([calendar.on(home, next), calendar.knownUntil(home)]))
            )
            assert.isTrue(Exit.isSuccess(exit), "the stored window is served, never a failure")
            if (Exit.isSuccess(exit)) assert.deepStrictEqual(Arr.map(exit.value[0], PickupType.key), ["GREY"], "with the days it holds")
            assert.isAtMost((yield* fake.calls).schedules - before, 1, "the down collector is asked once per call")
          })
        )
      }),
    { arbitrary: { runs: 40 } }
  )
})

describe("ResponseCache's schedule window", () => {
  /** The range the collector is asked for on a cold question at `iso`, through the cached Calendar. */
  const askedAt = (iso: string) =>
    Effect.gen(function*() {
      yield* at(iso)
      const fake = yield* Testing.makeFake()
      const asked = yield* Ref.make<ReadonlyArray<Collector.ScheduleQuery>>([])
      const recording: Collector.WasteCollector = {
        ...fake,
        schedules: (query) => Effect.andThen(Ref.update(asked, (all) => [...all, query]), fake.schedules(query))
      }
      yield* cached(recording, Effect.gen(function*() {
        const { calendar, home } = yield* ask
        yield* ResponseCache.perRequest(Effect.all([calendar.knownUntil(home), calendar.upcoming(home, { days: 366 })]))
      }))
      return Arr.map(yield* Ref.get(asked), (q) => `${q.from}..${q.to}`)
    })

  it.effect("never asks for the year after next in November and December: no question reaches it", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* askedAt("2026-11-01T12:00:00Z"), ["2026-08-01..2027-12-31"])
      assert.deepStrictEqual(yield* askedAt("2026-12-15T12:00:00Z"), ["2026-10-01..2027-12-31"])
      assert.deepStrictEqual(yield* askedAt("2026-12-30T12:00:00Z"), ["2026-10-01..2027-12-31"])
    }))

  it.effect("on 31 December a year and a day ahead is the first of the year after next, and the window reaches it", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* askedAt("2026-12-31T12:00:00Z"), ["2026-10-01..2028-01-01"])
    }))

  it.effect("from January to October the window is as before: the look-back, this year and next", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* askedAt("2027-01-15T12:00:00Z"), ["2026-11-01..2028-03-06"])
      assert.deepStrictEqual(yield* askedAt("2027-03-01T12:00:00Z"), ["2026-12-01..2028-05-04"])
      assert.deepStrictEqual(yield* askedAt("2027-10-31T12:00:00Z"), ["2027-08-01..2028-12-04"])
    }))

  it.effect("the window always reaches as far as any Calendar question", () =>
    Effect.sync(() => {
      assert.strictEqual(ResponseCache.defaults.horizonDays, Calendar.MAX_RANGE_DAYS)
      assert.strictEqual(ResponseCache.defaults.lookbackDays, Calendar.LOOKBACK_DAYS)
    }))

  it.effect("for every day from 2026 through 5 January 2029, the window holds the look-back and a year and a day ahead, and never more years than before", () =>
    Effect.sync(() => {
      const first = PlainDate.PlainDate.make("2026-01-01")
      const last = PlainDate.PlainDate.make("2029-01-05")
      // Every day, leap year 2028 and both turns of the year included (1,101 days).
      const days = Arr.unfold(first, (day) => day <= last ? Option.some([day, PlainDate.addDays(day, 1)] as const) : Option.none())
      assert.strictEqual(days.length, 1101)
      const options = ResponseCache.defaults
      Arr.forEach(days, (today) => {
        const end = ResponseCache.windowEnd(today, options)
        const before = PlainDate.addDays(PlainDate.firstOfMonth(today), options.windowDays)
        assert.isTrue(end >= PlainDate.addDays(today, Calendar.MAX_RANGE_DAYS), today)
        assert.isTrue(end <= before, today)
        // Into the year after next only on the day a question reaches it.
        const afterNext = PlainDate.toParts(today).year + 2
        assert.strictEqual(
          PlainDate.toParts(end).year >= afterNext,
          PlainDate.toParts(PlainDate.addDays(today, Calendar.MAX_RANGE_DAYS)).year >= afterNext,
          today
        )
      })
    }))
})

describe("ResponseCache for the locator", () => {
  /** Runs `body` against a cached Calendar whose register is `locator`. */
  const withRegister = <A, E>(
    locator: Testing.FakeLocator,
    body: Effect.Effect<A, E, Calendar.Calendar>,
    store: Layer.Layer<KVS.KeyValueStore>
  ) =>
    Effect.flatMap(Testing.makeFake(), (fake) =>
      body.pipe(
        Effect.provide(
          Calendar.layerOf(fake).pipe(
            Layer.provide(ResponseCache.layer({ secret })),
            Layer.provide(Layer.succeed(Locator.Locator, locator)),
            Layer.provide(store)
          )
        )
      ))

  const resolveHome = Effect.flatMap(
    Effect.service(Calendar.Calendar),
    (calendar) => calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })
  )

  it.effect("asks the register once per postcode", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const locator = yield* Testing.makeLocator()
      const store = yield* Layer.build(KVS.layerMemory).pipe(Effect.map((context) => Layer.succeedContext(context)))
      yield* withRegister(locator, Effect.zip(resolveHome, resolveHome), store)
      yield* withRegister(locator, resolveHome, store)
      assert.strictEqual(yield* locator.calls, 1)
    }).pipe(Effect.scoped))

  it.effect("refetches a retired municipality immediately and reuses the replacement", () =>
    Effect.gen(function*() {
      const before = yield* Testing.makeLocator({ "0000ZZ": [elsewhere] })
      const after = { ...yield* Testing.makeLocator(), retiredCodes: [elsewhere.code] }
      const store = yield* Layer.build(KVS.layerMemory).pipe(Effect.map((context) => Layer.succeedContext(context)))
      yield* Effect.flip(withRegister(before, resolveHome, store))
      yield* withRegister(after, resolveHome, store)
      yield* withRegister(after, resolveHome, store)
      assert.strictEqual(yield* after.calls, 1)
    }).pipe(Effect.scoped))

  it.effect("never routes on a retired municipality during a register outage", () =>
    Effect.gen(function*() {
      const before = yield* Testing.makeLocator()
      const after = { ...yield* Testing.makeLocator(), retiredCodes: [Testing.testMunicipality.code] }
      const store = yield* Layer.build(KVS.layerMemory).pipe(Effect.map((context) => Layer.succeedContext(context)))
      yield* withRegister(before, resolveHome, store)
      yield* TestClock.adjust("31 days")
      yield* after.setDown(true)
      const error = yield* Effect.flip(withRegister(after, resolveHome, store))
      assert.strictEqual(error._tag, "LocatorUnavailable")
    }).pipe(Effect.scoped))

  it.effect("bridges a register outage with the municipality it knew", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const locator = yield* Testing.makeLocator()
      const store = yield* Layer.build(KVS.layerMemory).pipe(Effect.map((context) => Layer.succeedContext(context)))
      yield* withRegister(locator, resolveHome, store)
      yield* at("2027-01-12T12:00:00Z") // 33 days: past the 30 an answer is fresh
      yield* locator.setDown(true)
      const home = yield* withRegister(locator, resolveHome, store)
      assert.strictEqual(home.address.id, "1000000001")
      yield* at("2027-01-20T12:00:00Z") // 41 days: past 30 + 7, too old to serve
      const error = yield* Effect.flip(withRegister(locator, resolveHome, store))
      assert.strictEqual(error._tag, "LocatorUnavailable")
    }).pipe(Effect.scoped))
})

describe("ResponseCache across a municipal merger", () => {
  // `elsewhere` merges into `Testing.testMunicipality`, as Wijdemeren (1696) into Hilversum (0402). The collector
  // serves both until its registry drops the old code; `served` is not in its cache version, so it keeps one.
  const gone = elsewhere
  const kept = Testing.testMunicipality
  const serving = (served: ReadonlyArray<Municipality.Municipality>) => Testing.makeFake({ coverage: { served, excluded: [] } })
  const retiring = (postCodes: Readonly<Record<string, ReadonlyArray<Municipality.Municipality>>>) =>
    Effect.map(Testing.makeLocator(postCodes), (locator) => ({ ...locator, retiredCodes: [gone.code] }))

  const through = <A, E>(
    collector: Collector.WasteCollector,
    locator: Locator.Interface,
    store: Layer.Layer<KVS.KeyValueStore>,
    body: Effect.Effect<A, E, Calendar.Calendar>
  ) =>
    body.pipe(
      Effect.provide(
        Calendar.layerOf(collector).pipe(
          Layer.provide(ResponseCache.layer({ secret })),
          Layer.provide(Layer.succeed(Locator.Locator, locator)),
          Layer.provide(store)
        )
      )
    )

  /** The home's municipality and its pickups on Monday 4 January 2027 (GREEN in the sample). */
  const answer = Effect.gen(function*() {
    const { calendar, home } = yield* ask
    return [home.municipality.code, Arr.map(yield* calendar.on(home, PlainDate.PlainDate.make("2027-01-04")), PickupType.key)] as const
  })

  /** A store that has answered the home under the old municipality on 28 December. */
  const warmed = Effect.gen(function*() {
    const store = yield* Layer.build(KVS.layerMemory).pipe(Effect.map((context) => Layer.succeedContext(context)))
    yield* at("2026-12-28T12:00:00Z")
    const before = yield* through(yield* serving([kept, gone]), yield* Testing.makeLocator({ "0000ZZ": [gone] }), store, answer)
    assert.deepStrictEqual(before, [gone.code, ["GREEN"]])
    return store
  })

  it.effect("deployed before the register moves, still answers under the old code, asking the register every time", () =>
    Effect.gen(function*() {
      const store = yield* warmed
      const register = yield* retiring({ "0000ZZ": [gone] })
      const collector = yield* serving([kept, gone])
      assert.deepStrictEqual(yield* through(collector, register, store, answer), [gone.code, ["GREEN"]])
      assert.deepStrictEqual(yield* through(collector, register, store, answer), [gone.code, ["GREEN"]])
      assert.strictEqual(yield* register.calls, 2, "a retired code is never answered from the store")
      // The price of deploying early: a register outage is not bridged for such a postcode.
      yield* register.setDown(true)
      assert.strictEqual((yield* Effect.flip(through(collector, register, store, answer)))._tag, "LocatorUnavailable")
    }).pipe(Effect.scoped))

  it.effect("between the register's move and the registry change, answers under the new code and keeps stored days", () =>
    Effect.gen(function*() {
      const store = yield* warmed
      yield* at("2027-01-01T12:00:00Z")
      const register = yield* retiring({ "0000ZZ": [kept] })
      const collector = yield* serving([kept, gone])
      // A register outage with only the old answer stored (four days old, fresh): an outage, never the old code.
      yield* register.setDown(true)
      assert.strictEqual((yield* Effect.flip(through(collector, register, store, answer)))._tag, "LocatorUnavailable")
      yield* register.setDown(false)
      // A collector outage: the address and its days are stored under the collector, not the municipality.
      yield* collector.setDown(true)
      assert.deepStrictEqual(yield* through(collector, register, store, answer), [kept.code, ["GREEN"]])
    }).pipe(Effect.scoped))

  it.effect("after the registry drops the old code, never routes by a stored old answer, fresh or in an outage", () =>
    Effect.gen(function*() {
      const store = yield* warmed
      yield* at("2027-01-02T12:00:00Z")
      const register = yield* retiring({ "0000ZZ": [kept] })
      const collector = yield* serving([kept])
      yield* register.setDown(true)
      assert.strictEqual((yield* Effect.flip(through(collector, register, store, answer)))._tag, "LocatorUnavailable")
      yield* register.setDown(false)
      assert.deepStrictEqual(yield* through(collector, register, store, answer), [kept.code, ["GREEN"]])
      // The new answer bridges a later register outage as any other.
      yield* at("2027-01-10T12:00:00Z")
      yield* register.setDown(true)
      assert.deepStrictEqual(yield* through(collector, register, store, answer), [kept.code, ["GREEN"]])
    }).pipe(Effect.scoped))

  it.effect("refetches a postcode stored across both municipalities", () =>
    Effect.gen(function*() {
      const store = yield* Layer.build(KVS.layerMemory).pipe(Effect.map((context) => Layer.succeedContext(context)))
      yield* at("2026-12-28T12:00:00Z")
      const collector = yield* serving([kept, gone])
      yield* through(collector, yield* Testing.makeLocator({ "0000ZZ": [kept, gone] }), store, answer)
      const register = yield* retiring({ "0000ZZ": [kept] })
      assert.deepStrictEqual(yield* through(collector, register, store, answer), [kept.code, ["GREEN"]])
      assert.strictEqual(yield* register.calls, 1)
    }).pipe(Effect.scoped))
})

describe("ResponseCache within one request", () => {
  it.effect("never leaves a question waiting on a sibling that was interrupted, at any step of its read", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const fake = yield* Testing.makeFake()
      const calendar = yield* Layer.build(
        Calendar.layerOf(fake).pipe(
          Layer.provide(ResponseCache.layer({ secret })),
          Layer.provide(Testing.layerLocator()),
          Layer.provide(KVS.layerMemory)
        )
      )
      const { home } = yield* Effect.provide(ask, calendar)
      // Interrupt the first question after each number of scheduler turns, so some interruption lands between the
      // request registering its read and starting it: the second question must still finish, whatever it gets.
      const stuckAt = yield* Effect.forEach(Arr.range(0, 200), (turns) =>
        ResponseCache.perRequest(Effect.gen(function*() {
          const cal = yield* Calendar.Calendar
          // The first question yields after every step, so `turns` moves the interruption through its read.
          const first = yield* Effect.forkChild(
            Effect.provideService(cal.upcoming(home, { days: 14 }), Scheduler.MaxOpsBeforeYield, 1)
          )
          yield* Effect.replicateEffect(Effect.yieldNow, turns)
          yield* Fiber.interrupt(first)
          const second = yield* Effect.forkChild(Effect.exit(cal.upcoming(home, { days: 14 })))
          const waited = yield* Effect.forkChild(Effect.timeoutOption(Fiber.await(second), "10 minutes"))
          // Past InFlight's own deadline (30 s), so a question waiting on a shared fetch has had its answer or error.
          yield* Effect.replicateEffect(TestClock.adjust("1 minute"), 10)
          if (Option.isSome(yield* Fiber.join(waited))) return Option.none()
          // The store and WebCrypto take real time, which the test clock does not move: give a question still
          // reading two real seconds before calling it stuck. One stuck on an interrupted sibling never finishes.
          const late = yield* TestClock.withLive(Effect.timeoutOption(Fiber.await(second), "2 seconds"))
          return Option.isNone(late) ? Option.some(turns) : Option.none()
        })).pipe(Effect.provide(calendar)))
      assert.deepStrictEqual(Arr.getSomes(stuckAt), [])
    }).pipe(Effect.scoped), 120_000)

  it.effect("a question waiting on a sibling's read can itself be interrupted", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const fake = yield* Testing.makeFake()
      const latch = yield* Deferred.make<void>()
      const blocked: Collector.WasteCollector = {
        ...fake,
        schedules: (query) => Effect.andThen(Deferred.await(latch), fake.schedules(query))
      }
      const calendar = yield* Layer.build(
        Calendar.layerOf(blocked).pipe(
          Layer.provide(ResponseCache.layer({ secret })),
          Layer.provide(Testing.layerLocator()),
          Layer.provide(KVS.layerMemory)
        )
      )
      const { home } = yield* Effect.provide(ask, calendar)
      const interrupted = yield* ResponseCache.perRequest(Effect.gen(function*() {
        const cal = yield* Calendar.Calendar
        // The first question reads the window and waits on the collector; the second waits on the first's read.
        const first = yield* Effect.forkChild(cal.upcoming(home, { days: 14 }))
        yield* TestClock.withLive(Effect.sleep("50 millis"))
        const second = yield* Effect.forkChild(cal.upcoming(home, { days: 14 }))
        yield* TestClock.withLive(Effect.sleep("50 millis"))
        const stop = yield* Effect.forkChild(Fiber.interrupt(second))
        const done = yield* TestClock.withLive(Effect.timeoutOption(Fiber.await(stop), "2 seconds"))
        yield* Deferred.succeed(latch, undefined)
        yield* Fiber.interrupt(first)
        return Option.isSome(done)
      })).pipe(Effect.provide(calendar))
      assert.isTrue(interrupted, "the waiting question ended when interrupted, before the sibling's read settled")
    }).pipe(Effect.scoped))

  /**
   * One cached Calendar, built once like the Worker's, over an in-memory store that counts its reads and
   * writes; with `deferWrites`, writes queue until drained.
   */
  const setup = (options: { readonly deferWrites?: boolean } = {}) => Effect.gen(function*() {
    const reads = yield* Ref.make(0)
    const writes = yield* Ref.make(0)
    const queued = yield* Ref.make<ReadonlyArray<Effect.Effect<void>>>([])
    const inner = yield* Effect.map(Layer.build(KVS.layerMemory), (context) => Context.get(context, KVS.KeyValueStore))
    const store = KVS.KeyValueStore.of({
      ...inner,
      get: (key) => Effect.andThen(Ref.update(reads, (n) => n + 1), inner.get(key)),
      set: (key, value) => Effect.andThen(Ref.update(writes, (n) => n + 1), inner.set(key, value))
    })
    const fake = yield* Testing.makeFake()
    const calendar = yield* Layer.build(
      Calendar.layerOf(fake).pipe(
        Layer.provide(ResponseCache.layer({
          secret,
          ...(options.deferWrites === true
            ? { defer: (write: Effect.Effect<void>) => Ref.update(queued, (all) => [...all, write]) }
            : {})
        })),
        Layer.provide(Testing.layerLocator()),
        Layer.provide(Layer.succeed(KVS.KeyValueStore, store))
      )
    )
    const run = <A, E>(body: Effect.Effect<A, E, Calendar.Calendar>) => Effect.provide(body, calendar)
    const drain = Effect.flatMap(Ref.getAndSet(queued, []), (all) => Effect.all(all, { discard: true }))
    const counts = Effect.all({ reads: Ref.getAndSet(reads, 0), writes: Ref.getAndSet(writes, 0), upstream: fake.calls })
    return { run, drain, counts, queued }
  })

  /** Everything a tool asks about one address: its pickups, how far they are known, and what is undated. */
  const everything = Effect.gen(function*() {
    const { calendar, home } = yield* ask
    const upcoming = yield* calendar.upcoming(home, { days: 14 })
    const knownUntil = yield* calendar.knownUntil(home)
    const unresolved = yield* calendar.unresolved(home)
    const onNewYear = yield* calendar.on(home, PlainDate.PlainDate.make("2027-01-02"))
    const next = yield* calendar.next(home)
    return { upcoming, knownUntil, unresolved, onNewYear, next }
  })

  it.effect("reads an address's schedule window once per request", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const { run, counts } = yield* setup()
      const outside = yield* run(everything)
      // Outside a request every question reads the store: the locator, the address and the window five times.
      assert.deepStrictEqual(yield* counts, { reads: 7, writes: 3, upstream: { findAddresses: 1, schedules: 1 } })
      const inside = yield* run(ResponseCache.perRequest(everything))
      assert.deepStrictEqual(inside, outside)
      assert.deepStrictEqual(yield* counts, { reads: 3, writes: 0, upstream: { findAddresses: 1, schedules: 1 } })
    }).pipe(Effect.scoped))

  it.effect("forgets the window when the request ends, so the 12-hour freshness still holds", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T08:00:00Z")
      const { run, counts } = yield* setup()
      yield* run(ResponseCache.perRequest(everything))
      yield* TestClock.adjust("13 hours")
      yield* run(ResponseCache.perRequest(everything))
      assert.strictEqual((yield* counts).upstream.schedules, 2)
    }).pipe(Effect.scoped))

  it.effect("answers before its writes land, asks the collector once meanwhile, and the next request hits", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const { run, drain, counts, queued } = yield* setup({ deferWrites: true })
      const first = yield* run(ResponseCache.perRequest(everything))
      assert.strictEqual((yield* Ref.get(queued)).length, 3, "the locator, address and schedule writes wait")
      assert.deepStrictEqual(yield* counts, { reads: 3, writes: 0, upstream: { findAddresses: 1, schedules: 1 } })
      yield* drain
      assert.strictEqual((yield* counts).writes, 3)
      const second = yield* run(ResponseCache.perRequest(everything))
      assert.deepStrictEqual(second, first)
      assert.deepStrictEqual(yield* counts, { reads: 3, writes: 0, upstream: { findAddresses: 1, schedules: 1 } })
      assert.strictEqual((yield* Ref.get(queued)).length, 0, "a hit writes nothing")
    }).pipe(Effect.scoped))
})

describe("ResponseCache across concurrent requests", () => {
  /**
   * One cached Calendar, built once like the Worker's, over a fake collector and register whose every call is held
   * on one latch, so all requests are provably in flight before any load settles.
   */
  const setup = (options: { readonly coalesce?: boolean } = {}) => Effect.gen(function*() {
    const latch = yield* Deferred.make<void>()
    /**
     * With coalescing off, each step (postcode, address, window) is also held until every request has reached it:
     * by then each has read the store for that step and missed, so none can find another's write instead of asking.
     */
    const everyone = yield* Ref.make(Number.POSITIVE_INFINITY)
    const step = () =>
      Effect.gen(function*() {
        const arrived = yield* Ref.make(0)
        const open = yield* Deferred.make<void>()
        const enter = Effect.gen(function*() {
          if (options.coalesce !== false) return
          const n = yield* Ref.updateAndGet(arrived, (k) => k + 1)
          if (n >= (yield* Ref.get(everyone))) yield* Deferred.succeed(open, undefined)
          yield* Deferred.await(open)
        })
        return { enter, arrived: Ref.get(arrived) }
      })
    const postcodeStep = yield* step()
    const [atPostcode, atAddress, atWindow] = [postcodeStep.enter, (yield* step()).enter, (yield* step()).enter]
    const writes = yield* Ref.make(0)
    const reads = yield* Ref.make(0)
    const inner = yield* Effect.map(Layer.build(KVS.layerMemory), (context) => Context.get(context, KVS.KeyValueStore))
    const store = KVS.KeyValueStore.of({
      ...inner,
      get: (key) => Effect.andThen(Ref.update(reads, (n) => n + 1), inner.get(key)),
      set: (key, value) => Effect.andThen(Ref.update(writes, (n) => n + 1), inner.set(key, value))
    })
    const fake = yield* Testing.makeFake()
    const held: Collector.WasteCollector = {
      ...fake,
      findAddresses: (query) => Effect.andThen(Effect.andThen(atAddress, Deferred.await(latch)), fake.findAddresses(query)),
      schedules: (query) => Effect.andThen(Effect.andThen(atWindow, Deferred.await(latch)), fake.schedules(query))
    }
    const register = yield* Testing.makeLocator()
    const locator: Locator.Interface = {
      name: register.name,
      municipalities: (postCode) => Effect.andThen(Effect.andThen(atPostcode, Deferred.await(latch)), register.municipalities(postCode))
    }
    const calendar = yield* Layer.build(
      Calendar.layerOf(held).pipe(
        Layer.provide(ResponseCache.layer({ secret, ...(options.coalesce === undefined ? {} : { coalesce: options.coalesce }) })),
        Layer.provide(Layer.succeed(Locator.Locator, locator)),
        Layer.provide(Layer.succeed(KVS.KeyValueStore, store))
      )
    )
    /** A real event-loop turn: WebCrypto (the cache's HMAC) settles on the host's loop, not on TestClock. */
    const turn = Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))
    const polling = TestClock.testClockWith((clock) => Effect.sync(() => clock.stateUnsafe().sleeps.length > 0))
    const untilAllAsk = (n: number): Effect.Effect<void> =>
      Effect.gen(function*() {
        if ((yield* postcodeStep.arrived) >= n) return
        if (yield* polling) return yield* Effect.die(new Error("with coalescing off, a request waited on another's fetch"))
        yield* turn
        return yield* untilAllAsk(n)
      })
    const untilRead = (n: number): Effect.Effect<void> =>
      Effect.flatMap(Ref.get(reads), (count) => count >= n ? Effect.void : Effect.andThen(turn, Effect.suspend(() => untilRead(n))))
    /**
     * `questions` as concurrent requests, answered once all are in flight: each has read the store for its postcode
     * (its first step) before the latch opens. Waiters poll on TestClock, so it moves on until every one is answered.
     */
    const together = <A, E>(questions: ReadonlyArray<Effect.Effect<A, E, Calendar.Calendar>>) =>
      Effect.gen(function*() {
        yield* Ref.set(everyone, questions.length)
        const fibers = yield* Effect.forEach(questions, (q) => Effect.forkChild(Effect.provide(ResponseCache.perRequest(q), calendar)))
        yield* untilRead(questions.length)
        yield* Effect.repeat(turn, { times: 20 })
        // Coalescing off: every request asks the register itself. One that waits on another's fetch instead (it
        // polls on TestClock) fails the test at once, rather than leaving the others held at the step forever.
        if (options.coalesce === false) yield* untilAllAsk(questions.length)
        yield* Deferred.succeed(latch, undefined)
        return yield* Effect.raceFirst(
          Effect.forEach(fibers, Fiber.join),
          Effect.forever(Effect.andThen(TestClock.adjust("10 millis"), turn))
        )
      })
    const counts = Effect.all({ register: register.calls, upstream: fake.calls, writes: Ref.get(writes) })
    return { together, counts }
  })

  const upcomingAt = (houseNumber: number, houseLetter?: string, addition?: string) =>
    Effect.gen(function*() {
      const calendar = yield* Calendar.Calendar
      const home = yield* calendar.resolve({
        postCode: "0000ZZ",
        houseNumber,
        ...(houseLetter === undefined ? {} : { houseLetter }),
        ...(addition === undefined ? {} : { addition })
      })
      return yield* calendar.answer(home, { from: PlainDate.PlainDate.make("2026-12-10"), to: PlainDate.PlainDate.make("2026-12-24") })
    })

  it.effect("cold questions about one address arriving together share one lookup, one window and one write each", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const { counts, together } = yield* setup()
      const answers = yield* together(Arr.makeBy(10, () => upcomingAt(1)))
      assert.isTrue(Arr.isReadonlyArrayNonEmpty(answers[0]!.pickups))
      assert.deepStrictEqual(Arr.map(answers, (answer) => answer.pickups), Arr.makeBy(10, () => answers[0]!.pickups))
      assert.deepStrictEqual(yield* counts, { register: 1, upstream: { findAddresses: 1, schedules: 1 }, writes: 3 })
    }).pipe(Effect.scoped))

  it.effect("every request logs its own lookups: the one that fetched as a miss, the others as shared", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const { counts, together } = yield* setup()
      const logged = yield* Ref.make<ReadonlyArray<ReadonlyArray<CallEvents.Event>>>([])
      yield* together(Arr.makeBy(3, () =>
        CallEvents.collect(upcomingAt(1), (events) => Ref.update(logged, (all) => [...all, events]))))
      const calls = yield* Ref.get(logged)
      assert.strictEqual(calls.length, 3)
      Arr.forEach(calls, (events) =>
        assert.deepStrictEqual(Arr.map(events, (e) => e.kind), ["municipality", "address", "schedule"]))
      // The postcode was held on the latch for all three: one request fetched it, two took its answer.
      const postcode = Arr.map(calls, (events) => events[0]!.outcome)
      assert.deepStrictEqual(Arr.sort(postcode, Order.String), ["miss", "shared", "shared"])
      // A later step is fetched once: a miss in one request; the others shared it, or read it from the store if its
      // write landed first (a hit).
      Arr.forEach(["address", "schedule"], (kind) => {
        const outcomes = Arr.map(calls, (events) => events.find((e) => e.kind === kind)!.outcome)
        assert.strictEqual(outcomes.filter((o) => o === "miss").length, 1, kind)
        Arr.forEach(outcomes, (o) => assert.include(["miss", "shared", "hit"], o, kind))
      })
      assert.deepStrictEqual(yield* counts, { register: 1, upstream: { findAddresses: 1, schedules: 1 }, writes: 3 })
    }).pipe(Effect.scoped))

  it.effect("switched off (coalesce: false), each asks on its own", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const { counts, together } = yield* setup({ coalesce: false })
      yield* together(Arr.makeBy(10, () => upcomingAt(1)))
      assert.deepStrictEqual(yield* counts, { register: 10, upstream: { findAddresses: 10, schedules: 10 }, writes: 30 })
    }).pipe(Effect.scoped))

  it.effect("two units of one number never share: each is looked up and answered on its own", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const { counts, together } = yield* setup()
      const homes = yield* together([
        Effect.map(Effect.flatMap(Effect.service(Calendar.Calendar), (c) => c.resolve({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "A", addition: "1" })), (at) => at.address.id),
        Effect.map(Effect.flatMap(Effect.service(Calendar.Calendar), (c) => c.resolve({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "A", addition: "2" })), (at) => at.address.id)
      ])
      assert.deepStrictEqual(homes, ["1000000002", "1000000003"])
      // One postcode, so one register lookup; two unit queries, so two lookups at the collector.
      assert.deepStrictEqual(yield* counts, { register: 1, upstream: { findAddresses: 2, schedules: 0 }, writes: 3 })
    }).pipe(Effect.scoped))
})

describe("ResponseCache when a shared fetch never settles", () => {
  /**
   * A cached Calendar whose collector's schedules and register hang while `stuck` is set, as a load whose request
   * died would. Waiters reach InFlight's deadline (30 s).
   */
  const setup = Effect.gen(function*() {
    const stuck = yield* Ref.make(false)
    const hung = yield* Ref.make(0)
    const hang = <A, E>(effect: Effect.Effect<A, E>) =>
      Effect.flatMap(Ref.get(stuck), (s) => s ? Effect.andThen(Ref.update(hung, (n) => n + 1), Effect.never) : effect)
    const fake = yield* Testing.makeFake()
    const held: Collector.WasteCollector = { ...fake, schedules: (query) => hang(fake.schedules(query)) }
    const register = yield* Testing.makeLocator()
    const locator: Locator.Interface = { name: register.name, municipalities: (postCode) => hang(register.municipalities(postCode)) }
    const calendar = yield* Layer.build(
      Calendar.layerOf(held).pipe(
        // Waiters look once a second, not every 10 ms: the same outcome at the deadline (its own timer), but 30
        // wake-ups instead of 3,000 to reach it, each a real turn of the scheduler, slow on a busy machine.
        Layer.provide(ResponseCache.layer({ secret, inFlight: { pollEvery: Duration.seconds(1) } })),
        Layer.provide(Layer.succeed(Locator.Locator, locator)),
        Layer.provide(KVS.layerMemory)
      )
    )
    const turn = Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))
    /** A leader, then a waiter, as two requests; the waiter's exit once the clock passes its deadline. */
    const waiterOf = <A, E>(question: Effect.Effect<A, E, Calendar.Calendar>) =>
      Effect.gen(function*() {
        const run = Effect.provide(ResponseCache.perRequest(question), calendar)
        const leader = yield* Effect.forkChild(run)
        yield* Effect.repeat(turn, { times: 20 })
        const waiter = yield* Effect.forkChild(Effect.exit(run))
        yield* Effect.repeat(turn, { times: 20 })
        const exit = yield* Effect.raceFirst(Fiber.join(waiter), Effect.forever(Effect.andThen(TestClock.adjust("1 second"), turn)))
        yield* Fiber.interrupt(leader)
        return exit
      })
    return { stuck, hung: Ref.get(hung), fake, calendar, waiterOf }
  })

  it.effect("a waiter at its deadline is a transient outage, never a second fetch", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const { stuck, hung, waiterOf } = yield* setup
      yield* Ref.set(stuck, true)
      const exit = yield* waiterOf(Effect.flatMap(Effect.service(Calendar.Calendar), (c) => c.resolve({ postCode: "0000ZZ", houseNumber: 1 })))
      assert.isTrue(Exit.isFailure(exit))
      const error = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined
      assert.instanceOf(error, LocatorUnavailable)
      assert.isTrue(error instanceof LocatorUnavailable && error.transient)
      assert.strictEqual(error instanceof LocatorUnavailable ? error.reason : undefined, "waitedTooLong")
      // Only the leader asked the register: the waiter did not ask again.
      assert.strictEqual(yield* hung, 1)
    }).pipe(Effect.scoped))

  it.effect("a waiter at its deadline is answered from its own stale entry, as in any outage", () =>
    Effect.gen(function*() {
      // Early enough that 13 hours later is still the same day in Amsterdam.
      yield* at("2026-12-10T06:00:00Z")
      const { stuck, hung, fake, calendar, waiterOf } = yield* setup
      const days = Effect.flatMap(ask, ({ calendar, home }) => calendar.upcoming(home, { days: 14 }))
      const before = yield* Effect.provide(ResponseCache.perRequest(days), calendar)
      assert.isTrue(Arr.isReadonlyArrayNonEmpty(before))
      // The window is stale after 12 hours; the address and the postcode are still fresh.
      yield* TestClock.adjust("13 hours")
      yield* Ref.set(stuck, true)
      const exit = yield* waiterOf(days)
      assert.isTrue(Exit.isSuccess(exit), String(exit))
      assert.deepStrictEqual(Exit.isSuccess(exit) ? exit.value : [], before)
      // The first answer fetched once; then only the leader asked, and hung.
      assert.deepStrictEqual([(yield* fake.calls).schedules, yield* hung], [1, 1])
    }).pipe(Effect.scoped))
})

describe("ResponseCache within one request, when the collector is down", () => {
  const over = (fake: Collector.WasteCollector, store: Layer.Layer<KVS.KeyValueStore>) =>
    Calendar.layerOf(fake).pipe(
      Layer.provide(ResponseCache.layer({ secret })),
      Layer.provide(Testing.layerLocator()),
      Layer.provide(store)
    )

  it.effect("replays a failed window for the rest of the request instead of asking again", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const fake = yield* Testing.makeFake()
      const store = Layer.succeedContext(yield* Layer.build(KVS.layerMemory))
      const calendar = yield* Layer.build(over(fake, store))
      const home = yield* Effect.provide(Effect.map(ask, (a) => a.home), calendar)
      yield* fake.setDown(true)
      const failures = yield* Effect.provide(
        ResponseCache.perRequest(Effect.gen(function*() {
          const calendar = yield* Calendar.Calendar
          const upcoming = yield* Effect.flip(calendar.upcoming(home, { days: 14 }))
          const knownUntil = yield* Effect.flip(calendar.knownUntil(home))
          return [upcoming._tag, knownUntil._tag]
        })),
        calendar
      )
      assert.deepStrictEqual(failures, ["CollectorUnavailable", "CollectorUnavailable"])
      assert.strictEqual((yield* fake.calls).schedules, 1, "asked once; the second question replayed the failure")
    }).pipe(Effect.scoped))

  it.effect("keeps a stale window for what it covers when a wider question fails", () =>
    Effect.gen(function*() {
      yield* at("2026-11-30T20:00:00Z")
      const fake = yield* Testing.makeFake()
      const calendar = yield* Layer.build(over(fake, Layer.succeedContext(yield* Layer.build(KVS.layerMemory))))
      const run = <A, E>(body: Effect.Effect<A, E, Calendar.Calendar>) => Effect.provide(body, calendar)
      const { home } = yield* run(ask)
      const before = yield* run(Effect.flatMap(Effect.service(Calendar.Calendar), (c) => c.upcoming(home, { days: 14 })))
      // The next month: the stored window (from 1 November) is 14 hours old and the collector is down.
      yield* fake.setDown(true)
      yield* at("2026-12-01T10:00:00Z")
      const seen = yield* run(ResponseCache.perRequest(Effect.gen(function*() {
        const calendar = yield* Calendar.Calendar
        const first = yield* calendar.upcoming(home, { days: 14 })
        // Past the stored window's end, inside this month's: not covered, so the collector is asked, and fails.
        const wider = yield* Effect.flip(calendar.pickups(home, { from: PlainDate.PlainDate.make("2026-12-01"), to: PlainDate.PlainDate.make("2028-01-20") }))
        const again = yield* calendar.upcoming(home, { days: 14 })
        return { first, wider: wider._tag, again }
      })))
      assert.strictEqual(seen.wider, "CollectorUnavailable")
      assert.deepStrictEqual(seen.again, seen.first, "the stale window still answers what it covers")
      assert.isTrue(before.length > 0)
    }).pipe(Effect.scoped))
})

describe("SealedStore when the platform's crypto fails", () => {
  it.effect("fails a write in the error channel (which the cache ignores), never as a defect", () =>
    Effect.gen(function*() {
      // A real Aead whose encrypt always fails, with a genuine CryptoError (a nonce of the wrong length).
      const broken = Layer.effect(
        Aead.Aead,
        Effect.map(Effect.service(Aead.Aead), (real) =>
          Aead.Aead.of({ ...real, encrypt: (key, plaintext) => real.encrypt(key, plaintext, { nonce: new Uint8Array(1) }) }))
      ).pipe(Layer.provide(Aead.layerWebCrypto))
      const store = yield* SealedStore.make({ secret, prefix: "t:" }).pipe(
        Effect.provide(Layer.mergeAll(broken, Mac.layerWebCrypto, KVS.layerMemory).pipe(Layer.provideMerge(SecureRandom.layerWebCrypto)))
      )
      const exit = yield* Effect.exit(store.set("k", "v"))
      assert.isTrue(Exit.isFailure(exit))
      assert.isFalse(Exit.hasDies(exit), "a crypto failure must not kill the request")
    }))
})

describe("SealedStore.make", () => {
  it.effect("runs in its own span, named for the operation", () =>
    Effect.gen(function*() {
      const native = yield* Effect.tracer
      const names: Array<string> = []
      const recording = Tracer.make({
        span(options) {
          names.push(options.name)
          return native.span(options)
        }
      })
      yield* SealedStore.make({ secret, prefix: "t:" }).pipe(
        Effect.provide(
          Layer.mergeAll(Aead.layerWebCrypto, Mac.layerWebCrypto, KVS.layerMemory).pipe(Layer.provideMerge(SecureRandom.layerWebCrypto))
        ),
        Effect.withTracer(recording)
      )
      assert.include(names, "SealedStore.make")
    }))
})

describe("ResponseCache for a collector whose empty answer can be an outage (emptyScheduleFresh)", () => {
  // Ximmio, 18 December 2026: for about four minutes every Meerlanden home came back with an empty calendar.
  const brief = Duration.minutes(5)
  const emptyHome = [{ address: Testing.testAddress("1000000001", "1", null, null), schedules: [] }]
  const doubting = (fake: Collector.WasteCollector): Collector.WasteCollector => ({ ...fake, emptyScheduleFresh: brief })
  const upcoming = Effect.gen(function*() {
    const { calendar, home } = yield* ask
    return Arr.map(yield* calendar.upcoming(home, { days: 14 }), (p) => p.date)
  })

  it.effect("believes an empty window for five minutes, then asks again", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T08:00:00Z")
      const fake = yield* Testing.makeFake({ entries: emptyHome })
      yield* cached(
        doubting(fake),
        Effect.gen(function*() {
          assert.deepStrictEqual(yield* upcoming, [])
          yield* TestClock.adjust("4 minutes")
          yield* upcoming
          assert.strictEqual((yield* fake.calls).schedules, 1, "still fresh")
          yield* TestClock.adjust("2 minutes")
          yield* upcoming
          assert.strictEqual((yield* fake.calls).schedules, 2, "past five minutes it is asked again")
        })
      )
    }))

  it.effect("shows the days once the collector answers with them again, five minutes after a wrong empty answer", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T08:00:00Z")
      const fake = yield* Testing.makeFake({ entries: emptyHome })
      yield* cached(
        doubting(fake),
        Effect.gen(function*() {
          assert.deepStrictEqual(yield* upcoming, [], "the outage's empty answer")
          yield* fake.setEntries(Testing.sampleEntries)
          yield* TestClock.adjust("5 minutes")
          yield* TestClock.adjust("1 second")
          assert.deepStrictEqual(yield* upcoming, ["2026-12-11", "2026-12-16", "2026-12-21"])
        })
      )
    }))

  it.effect("keeps the 12-hour freshness for a window with dates", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T08:00:00Z")
      const fake = yield* Testing.makeFake()
      yield* cached(
        doubting(fake),
        Effect.gen(function*() {
          yield* upcoming
          yield* TestClock.adjust("6 minutes")
          yield* upcoming
          yield* TestClock.adjust("11 hours")
          yield* upcoming
          assert.strictEqual((yield* fake.calls).schedules, 1, "fresh for 12 hours")
          yield* TestClock.adjust("1 hour")
          yield* upcoming
          assert.strictEqual((yield* fake.calls).schedules, 2)
        })
      )
    }))

  it.effect("never serves an empty window stale during an outage; a window with dates still is", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T08:00:00Z")
      const empty = yield* Testing.makeFake({ entries: emptyHome })
      yield* cached(
        doubting(empty),
        Effect.gen(function*() {
          yield* upcoming
          yield* empty.setDown(true)
          yield* TestClock.adjust("6 minutes")
          assert.strictEqual((yield* Effect.flip(upcoming))._tag, "CollectorUnavailable", "unavailable, never 'no pickups'")
        })
      )
      const dated = yield* Testing.makeFake()
      yield* cached(
        doubting(dated),
        Effect.gen(function*() {
          yield* upcoming
          yield* dated.setDown(true)
          yield* TestClock.adjust("13 hours")
          assert.deepStrictEqual(yield* upcoming, ["2026-12-11", "2026-12-16", "2026-12-21"], "stale but served")
        })
      )
    }))

  it.effect("a window holding only a schedule Kliko cannot date is not empty: 12 hours fresh, and served stale", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T08:00:00Z")
      const fake = yield* Testing.makeFake({
        entries: [{
          address: Testing.testAddress("1000000001", "1", null, null),
          schedules: [unresolvedSchedule(PickupType.Paper, "start_date_unknown")]
        }]
      })
      const unresolvedTypes = Effect.gen(function*() {
        const { calendar, home } = yield* ask
        return Arr.map(yield* calendar.unresolved(home), (u) => PickupType.key(u.type))
      })
      yield* cached(
        doubting(fake),
        Effect.gen(function*() {
          assert.deepStrictEqual(yield* unresolvedTypes, ["PAPER"])
          yield* TestClock.adjust("6 minutes")
          assert.deepStrictEqual(yield* unresolvedTypes, ["PAPER"])
          assert.strictEqual((yield* fake.calls).schedules, 1, "fresh past five minutes")
          yield* fake.setDown(true)
          yield* TestClock.adjust("13 hours")
          assert.deepStrictEqual(yield* unresolvedTypes, ["PAPER"], "stale but served")
        })
      )
    }))

  it.effect("without emptyScheduleFresh, an empty window is cached like any other", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T08:00:00Z")
      const fake = yield* Testing.makeFake({ entries: emptyHome })
      yield* cached(
        fake,
        Effect.gen(function*() {
          yield* upcoming
          yield* TestClock.adjust("6 hours")
          yield* upcoming
          assert.strictEqual((yield* fake.calls).schedules, 1)
        })
      )
    }))

  const minute = 60_000
  const staleLimit = 12 * 60 * minute + 7 * 24 * 60 * minute
  it.effect.prop(
    "whatever the window and however long the collector has been down, the window is answered exactly while it is fresh or may be stale",
    {
      // Every bound by construction, a millisecond either side: five minutes, 12 hours, 12 hours and 7 days. A third of
      // the deltas fall between the empty window's five minutes and the dated one's 12 hours, where the two differ.
      delta: Schema.Union([
        Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: staleLimit + 60 * minute })),
        Schema.Literals([0, 5 * minute - 1, 5 * minute, 5 * minute + 1, 12 * 60 * minute, 12 * 60 * minute + 1, staleLimit, staleLimit + 1]),
        Schema.Int.check(Schema.isBetween({ minimum: 5 * minute + 1, maximum: 12 * 60 * minute }))
      ])
    },
    ({ delta }) =>
      // Every shape of window at every delta.
      Effect.forEach(["empty", "dated", "unresolvedOnly"] as const, (shape) => Effect.gen(function*() {
        yield* at("2026-12-10T08:00:00Z")
        const schedules = {
          empty: [],
          dated: [{ type: PickupType.Grey, dates: [PlainDate.PlainDate.make("2026-12-21")] }],
          unresolvedOnly: [unresolvedSchedule(PickupType.Paper, "start_date_unknown")]
        }[shape]
        const fake = yield* Testing.makeFake({ entries: [{ address: Testing.testAddress("1000000001", "1", null, null), schedules }] })
        // A fixed day and the types Kliko cannot date: the same answer from the window whenever it is asked.
        const answer = Effect.gen(function*() {
          const { calendar, home } = yield* ask
          const day = yield* calendar.on(home, PlainDate.PlainDate.make("2026-12-21"))
          const undated = yield* calendar.unresolved(home)
          return [Arr.map(day, PickupType.key), Arr.map(undated, (u) => PickupType.key(u.type))]
        })
        yield* cached(
          doubting(fake),
          Effect.gen(function*() {
            const first = yield* answer
            yield* fake.setDown(true)
            yield* TestClock.adjust(Duration.millis(delta))
            const later = yield* Effect.exit(answer)
            const fresh = delta <= (shape === "empty" ? 5 * minute : 12 * 60 * minute)
            const stale = shape !== "empty" && delta <= staleLimit
            if (fresh || stale) assert.deepStrictEqual(later, Exit.succeed(first), "the window, as first answered")
            else assert.isTrue(Exit.isFailure(later) && Cause.squash(later.cause) instanceof CollectorUnavailable, "the outage, never 'no pickups'")
          })
        )
      }), { discard: true }),
    { arbitrary: { runs: 12 } }
  )
})

describe("ResponseCache across a change of a collector's rules (its cacheVersion)", () => {
  /** One store kept across deploys; each deploy builds its own cached Calendar over it, as a new Worker version would. */
  const deploy = <A, E>(
    store: Layer.Layer<KVS.KeyValueStore>,
    collectors: Arr.NonEmptyReadonlyArray<Collector.WasteCollector>,
    body: Effect.Effect<A, E, Calendar.Calendar>
  ) =>
    body.pipe(
      Effect.provide(
        Calendar.layerOf(...collectors).pipe(
          Layer.provide(ResponseCache.layer({ secret })),
          Layer.provide(Testing.layerLocator({ "0000ZZ": [Testing.testMunicipality], "0000ZY": [elsewhere] })),
          Layer.provide(store)
        )
      )
    )
  const sharedStore = Effect.map(Layer.build(KVS.layerMemory), Layer.succeedContext)
  const week = Effect.gen(function*() {
    const { calendar, home } = yield* ask
    return yield* calendar.upcoming(home, { days: 7 })
  })
  const down = new CollectorUnavailable({ collector: "Fake Collector", transient: true, reason: "network", detail: "down in the test" })

  it.effect("never reads an address or a window stored under another version; the same version still hits", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T08:00:00Z")
      const store = yield* sharedStore
      const before = yield* Testing.makeFake({ cacheVersion: "1" })
      yield* deploy(store, [before], week)
      const after = yield* Testing.makeFake({ cacheVersion: "2" })
      yield* deploy(store, [after], week)
      assert.deepStrictEqual(
        [(yield* after.calls).findAddresses, (yield* after.calls).schedules],
        [1, 1],
        "the new version asks the collector again"
      )
      const same = yield* Testing.makeFake({ cacheVersion: "1" })
      yield* deploy(store, [same], week)
      assert.deepStrictEqual(
        [(yield* same.calls).findAddresses, (yield* same.calls).schedules],
        [0, 0],
        "an unchanged version is answered from the store"
      )
    }).pipe(Effect.scoped))

  it.effect("never serves a window stored under another version as stale while the collector is down", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T08:00:00Z")
      const store = yield* sharedStore
      yield* deploy(store, [yield* Testing.makeFake({ cacheVersion: "1" })], week)
      yield* TestClock.adjust("13 hours")
      const windowDown = (cacheVersion: string) =>
        Effect.map(Testing.makeFake({ cacheVersion }), (fake): Collector.WasteCollector => ({
          ...fake,
          schedules: () => Effect.fail(down)
        }))
      const unchanged = yield* Effect.exit(deploy(store, [yield* windowDown("1")], week))
      assert.isTrue(Exit.isSuccess(unchanged), "control: the same version is served stale")
      const changed = yield* Effect.flip(deploy(store, [yield* windowDown("2")], week))
      assert.strictEqual(changed._tag, "CollectorUnavailable")
    }).pipe(Effect.scoped))

  it.effect("never serves an address stored under another version as stale while the collector is down", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T08:00:00Z")
      const store = yield* sharedStore
      yield* deploy(store, [yield* Testing.makeFake({ cacheVersion: "1" })], ask)
      yield* TestClock.adjust("31 days")
      const allDown = (cacheVersion: string) =>
        Effect.tap(Testing.makeFake({ cacheVersion }), (fake) => fake.setDown(true))
      const unchanged = yield* Effect.exit(deploy(store, [yield* allDown("1")], ask))
      assert.isTrue(Exit.isSuccess(unchanged), "control: the same version is served stale")
      const changed = yield* Effect.flip(deploy(store, [yield* allDown("2")], ask))
      assert.strictEqual(changed._tag, "CollectorUnavailable")
    }).pipe(Effect.scoped))

  it.effect("a change at one collector leaves another collector's entries as hits", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T08:00:00Z")
      const store = yield* sharedStore
      const both = Effect.gen(function*() {
        const calendar = yield* Calendar.Calendar
        const here = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })
        const there = yield* calendar.resolve({ postCode: "0000ZY", houseNumber: 1 })
        yield* calendar.upcoming(here, { days: 7 })
        yield* calendar.upcoming(there, { days: 7 })
      })
      const aOf = (cacheVersion: string) => Testing.makeFake({ id: "a", cacheVersion })
      const bt = Testing.makeFake({
        id: "b",
        cacheVersion: "1",
        coverage: { served: [elsewhere], excluded: [] },
        entries: Arr.map(Testing.sampleEntries, (entry) => ({
          ...entry,
          address: { ...entry.address, postCode: PostCode.make("0000ZY") }
        }))
      })
      yield* deploy(store, [yield* aOf("1"), yield* bt], both)
      const a = yield* aOf("2")
      const b = yield* bt
      yield* deploy(store, [a, b], both)
      assert.deepStrictEqual([(yield* a.calls).findAddresses, (yield* a.calls).schedules], [1, 1], "a changed: asked again")
      assert.deepStrictEqual([(yield* b.calls).findAddresses, (yield* b.calls).schedules], [0, 0], "b unchanged: all hits")
    }).pipe(Effect.scoped))
})

describe("Collector.cacheVersion", () => {
  const Entry = Schema.Struct({
    id: Schema.String,
    name: Schema.String,
    served: Schema.Array(Schema.String),
    sources: Schema.Array(Schema.String),
    codes: Schema.Record(Schema.String, Schema.String)
  })
  const entry: typeof Entry.Type = { id: "x", name: "X", served: ["0001"], sources: ["https://x.test"], codes: { a: "GREY", b: "GREEN" } }

  it("changes with the revision and with any field an answer may depend on", () => {
    const base = Collector.cacheVersion(1, Entry, entry)
    assert.notStrictEqual(Collector.cacheVersion(2, Entry, entry), base)
    assert.notStrictEqual(Collector.cacheVersion(1, Entry, { ...entry, codes: { ...entry.codes, b: "PAPER" } }), base)
  })

  it("leaves out exactly the twelve reviewed fields: adding one is a decision this test makes visible", () => {
    assert.deepStrictEqual(Collector.NOT_IN_ANSWERS, [
      "served",
      "excluded",
      "handovers",
      "starts",
      "upcoming",
      "sources",
      "verifiedAt",
      "website",
      "name",
      "attribution",
      // Read when the question is answered (`Calendar.uncarried`), never stored.
      "uncarried",
      // Read when the question is answered (the `no_bin_day_confirmed` schedule), never stored.
      "treeDayOnly"
    ])
  })

  it("stays the same for what only routing reads, and for another order of keys", () => {
    const base = Collector.cacheVersion(1, Entry, entry)
    assert.strictEqual(Collector.cacheVersion(1, Entry, { ...entry, name: "Y", served: ["0001", "0002"], sources: [] }), base)
    assert.strictEqual(Collector.cacheVersion(1, Entry, { ...entry, codes: { b: "GREEN", a: "GREY" } }), base)
  })
})
