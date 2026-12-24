/**
 * Pre-caching (`KLIKO_PRECACHE`): off unless switched on, and with it the scheduled run keeps the owner's calendar
 * fresh around the clock, without ever failing or naming the address. Postcodes 0000ZZ-0014ZZ only.
 */
import { assert, describe, it } from "@effect/vitest"
import { type Address, Calendar, CallEvents, PlainDate, ResponseCache, Testing } from "@kliko/core"
import * as Arr from "effect/Array"
import * as ConfigProvider from "effect/ConfigProvider"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as KeyValueStore from "effect/persistence/KeyValueStore"
import * as References from "effect/References"
import { TestClock } from "effect/testing"
import * as Availability from "../src/Availability.ts"
import * as Precache from "../src/Precache.ts"
import { settings } from "./harness.ts"

const home: Address.AddressInput = { postCode: "0000ZZ", houseNumber: 1 }

/** The scheduled run over a fake collector, and a caller that shares its store but never refreshes anything itself. */
const setup = (now = "2026-12-14T00:17:00Z") => Effect.gen(function*() {
  yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(now)))
  const fake = yield* Testing.makeFake()
  const store = Layer.succeedContext(yield* Layer.build(KeyValueStore.layerMemory))
  const calendarOver = (options: Partial<ResponseCache.Options>) =>
    Layer.build(Calendar.layerOf(fake).pipe(
      Layer.provide(ResponseCache.layer({ secret: settings().cacheSecret, ...options })),
      Layer.provide(Testing.layerLocator()),
      Layer.provide(store)
    ))
  const run = Effect.provide(Precache.keepWarm(home), yield* calendarOver(Precache.cacheOptions))
  const caller = yield* calendarOver({ scheduleFresh: Precache.SCHEDULE_FRESH })
  /** How the calendar was read for one question. */
  const ask = Effect.gen(function*() {
    const outcomes: Array<string> = []
    yield* CallEvents.collect(
      Effect.gen(function*() {
        const calendar = yield* Calendar.Calendar
        const today = yield* PlainDate.today()
        return yield* calendar.answer(yield* calendar.resolve(home), { from: today, to: PlainDate.addDays(today, 14) })
      }).pipe(ResponseCache.perRequest, Effect.provide(caller)),
      (events) => Effect.sync(() => outcomes.push(...events.map((e) => `${e.kind} ${e.outcome}`)))
    )
    return outcomes
  })
  return { fake, run, ask }
})

describe("KLIKO_PRECACHE", () => {
  const precache = (env: Record<string, string>) => Availability.precache.parse(ConfigProvider.fromEnv({ env }))

  it.effect("unset or blank is off; a true value switches it on; anything else fails", () =>
    Effect.gen(function*() {
      assert.isFalse(yield* precache({}))
      assert.isFalse(yield* precache({ KLIKO_PRECACHE: " " }))
      assert.isFalse(yield* precache({ KLIKO_PRECACHE: "off" }))
      assert.isTrue(yield* precache({ KLIKO_PRECACHE: "on" }))
      assert.isTrue(yield* precache({ KLIKO_PRECACHE: "true" }))
      assert.isTrue(Exit.isFailure(yield* Effect.exit(precache({ KLIKO_PRECACHE: "sometimes" }))))
    }))
})

describe("a home asked about once a day, with no default address", () => {
  /** How the calendar was read on each of `count` daily questions, the same minute of the day. */
  const daily = (options: Partial<ResponseCache.Options>, count: number) =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-14T18:00:00Z")))
      const fake = yield* Testing.makeFake()
      const context = yield* Layer.build(Calendar.layerOf(fake).pipe(
        Layer.provide(ResponseCache.layer({ secret: settings().cacheSecret, ...options })),
        Layer.provide(Testing.layerLocator()),
        Layer.provide(KeyValueStore.layerMemory)
      ))
      const outcomes: Array<string> = []
      for (const _ of Arr.range(1, count)) {
        yield* CallEvents.collect(
          Effect.provide(Precache.keepWarm(home), context),
          (events) => Effect.sync(() => outcomes.push(...events.filter((e) => e.kind === "schedule").map((e) => e.outcome)))
        )
        yield* TestClock.adjust("24 hours")
      }
      return outcomes
    }).pipe(Effect.scoped)

  it.effect("waits for the collector the first day only; without pre-caching, every day", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* daily(Precache.cacheOptions, 5), ["miss", "hit", "hit", "hit", "hit"])
      assert.deepStrictEqual(yield* daily({}, 5), ["miss", "miss", "miss", "miss", "miss"])
    }))

  it("never lets a calendar stand in for longer in an outage than its shortfall allows", () => {
    // The cache serves a stale window up to ceil(fresh + stale) days short of a question; 24 hours keep that at 8.
    assert.strictEqual(Math.ceil(Duration.toDays(Duration.sum(Precache.SCHEDULE_FRESH, ResponseCache.defaults.staleFor))), 8)
  })
})

describe("the scheduled run", () => {
  it("runs every three hours, often enough that a calendar never gets from its refresh age to expiry unread", () => {
    assert.strictEqual(Precache.CRON, "17 */3 * * *")
    assert.isBelow(Duration.toHours(Precache.REFRESH_AFTER) + 3, Duration.toHours(Precache.SCHEDULE_FRESH))
  })

  it.effect("keeps the calendar in the cache for four days: a question just before each run is a hit", () =>
    Effect.gen(function*() {
      const { ask, fake, run } = yield* setup()
      yield* run
      for (const _ of Arr.range(1, 32)) {
        yield* TestClock.adjust("179 minutes")
        assert.deepStrictEqual(yield* ask, ["municipality hit", "address hit", "schedule hit"])
        yield* TestClock.adjust("1 minute")
        yield* run
      }
      // One read every 6 to 9 hours over 96, not one per run.
      const { schedules } = yield* fake.calls
      assert.isAtMost(schedules, 17)
      assert.isAtLeast(schedules, 10)
    }).pipe(Effect.scoped))

  it.effect("reads last year's calendar again soon after New Year's midnight, so the first question of the morning is a hit", () =>
    Effect.gen(function*() {
      // 22:17 in Amsterdam, the last run of the year; the next is at 01:17.
      const { ask, fake, run } = yield* setup("2026-12-31T21:17:00Z")
      yield* run
      yield* TestClock.adjust("3 hours")
      yield* run
      assert.strictEqual((yield* fake.calls).schedules, 2, "three hours old, but last year's: never served in the new year")
      yield* TestClock.adjust("2 hours")
      assert.deepStrictEqual(yield* ask, ["municipality hit", "address hit", "schedule hit"])
    }).pipe(Effect.scoped))

  it.effect("never fails, and an outage is logged without the address", () =>
    Effect.gen(function*() {
      const lines: Array<string> = []
      const logger = Logger.make((options) =>
        lines.push(JSON.stringify([options.message, options.fiber.getRef(References.CurrentLogAnnotations)])))
      const { fake, run } = yield* setup()
      yield* fake.setDown(true)
      yield* Effect.provide(run, Logger.layer([logger]))
      assert.isAbove(lines.length, 0)
      for (const line of lines) for (const part of ["0000ZZ", "Teststraat", "Testdorp"]) assert.notInclude(line, part)
    }).pipe(Effect.scoped))
})
