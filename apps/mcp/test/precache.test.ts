/**
 * Pre-caching (`KLIKO_PRECACHE`): only `on` (or another true value) switches it on. Unset, blank, `off` and any other
 * value leave the cache exactly as it is without it: 12 hours fresh, nothing read after the answer, and no Cron
 * Trigger. On, a calendar older than 6 hours is read again after the answer, still fresh for 12 hours.
 * Postcode 0000ZZ only.
 */
import { assert, describe, it } from "@effect/vitest"
import { type Address, Calendar, CallEvents, PlainDate, ResponseCache, Testing } from "@kliko/core"
import * as Arr from "effect/Array"
import * as ConfigProvider from "effect/ConfigProvider"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as KeyValueStore from "effect/persistence/KeyValueStore"
import * as Ref from "effect/Ref"
import { TestClock } from "effect/testing"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import * as Answers from "../src/Answers.ts"
import * as Availability from "../src/Availability.ts"
import * as Precache from "../src/Precache.ts"
import { settings } from "./harness.ts"

const home: Address.AddressInput = { postCode: "0000ZZ", houseNumber: 1 }
const precache = (env: Record<string, string>) => Availability.precache.parse(ConfigProvider.fromEnv({ env }))

/** Values that must leave the Worker as it is: unset, blank, the literal `off`, other false values and typos. */
const offs: ReadonlyArray<Record<string, string>> = [
  {},
  { KLIKO_PRECACHE: "" },
  { KLIKO_PRECACHE: " " },
  { KLIKO_PRECACHE: "off" },
  { KLIKO_PRECACHE: "OFF" },
  { KLIKO_PRECACHE: "false" },
  { KLIKO_PRECACHE: "0" },
  { KLIKO_PRECACHE: "no" },
  { KLIKO_PRECACHE: "sometimes" },
  { KLIKO_PRECACHE: "of" }
]

/**
 * A calendar over a fake collector, its cache built with the options the Worker derives from `env` (as
 * `Answers.layer` does). Deferred work queues until `drain` runs it, as `waitUntil` runs it after the answer.
 */
const setup = (env: Record<string, string>) =>
  Effect.gen(function*() {
    yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-14T18:00:00Z")))
    const on = yield* precache(env)
    const fake = yield* Testing.makeFake()
    const queued = yield* Ref.make<ReadonlyArray<Effect.Effect<void>>>([])
    const context = yield* Layer.build(Calendar.layerOf(fake).pipe(
      Layer.provide(ResponseCache.layer({
        secret: settings().cacheSecret,
        defer: (work) => Ref.update(queued, (all) => [...all, work]),
        ...Precache.cacheOptions(on)
      })),
      Layer.provide(Testing.layerLocator()),
      Layer.provide(KeyValueStore.layerMemory)
    ))
    const drain: Effect.Effect<void> = Effect.flatMap(Ref.getAndSet(queued, []), (work) =>
      Arr.isReadonlyArrayNonEmpty(work) ? Effect.andThen(Effect.forEach(work, (w) => w, { discard: true }), Effect.suspend(() => drain)) : Effect.void)
    /** How the window was read for one question, and how much work it left for after the answer. */
    const ask = Effect.gen(function*() {
      const outcomes: Array<string> = []
      yield* CallEvents.collect(
        Effect.gen(function*() {
          const calendar = yield* Calendar.Calendar
          const today = yield* PlainDate.today()
          return yield* calendar.answer(yield* calendar.resolve(home), { from: today, to: PlainDate.addDays(today, 14) })
        }).pipe(ResponseCache.perRequest, Effect.provide(context)),
        (events) => Effect.sync(() => outcomes.push(...events.filter((e) => e.kind === "schedule").map((e) => e.outcome)))
      )
      return { outcomes, deferred: (yield* Ref.get(queued)).length }
    })
    const asked = Effect.map(fake.calls, (calls) => calls.schedules)
    return { ask, drain, asked }
  })

describe("KLIKO_PRECACHE", () => {
  it.effect("is on only for a true value; unset, blank, off and anything else are off, and never fail", () =>
    Effect.gen(function*() {
      for (const env of offs) assert.isFalse(yield* precache(env), JSON.stringify(env))
      for (const value of ["on", "ON", " on ", "true", "yes", "1"]) assert.isTrue(yield* precache({ KLIKO_PRECACHE: value }), value)
    }))

  it("off adds nothing to the cache's options, so it keeps its defaults: 12 hours fresh, nothing read ahead", () => {
    assert.deepStrictEqual(Precache.cacheOptions(false), {})
    assert.isUndefined(ResponseCache.defaults.refreshAfter)
    assert.isTrue(Duration.equals(ResponseCache.defaults.scheduleFresh, Duration.hours(12)))
    // On changes `refreshAfter` alone: freshness stays the cache's own.
    assert.deepStrictEqual(Object.keys(Precache.cacheOptions(true)), ["refreshAfter"])
  })

  it.effect("the Worker's cache options with it off are exactly those without it: secret, defer, coalesce, detach", () =>
    Effect.gen(function*() {
      const defer = (write: Effect.Effect<void>) => write
      const base = { disabled: [], cacheSecret: settings().cacheSecret, defer, coalesce: true, detach: defer }
      const without = Answers.cacheOptions(base)
      assert.deepStrictEqual(Object.keys(without).sort(), ["coalesce", "defer", "inFlight", "secret"])
      for (const env of offs) assert.deepStrictEqual(Answers.cacheOptions({ ...base, precache: yield* precache(env) }), without, JSON.stringify(env))
      assert.deepStrictEqual(Answers.cacheOptions({ ...base, precache: true }), { ...without, refreshAfter: Precache.REFRESH_AFTER })
    }))

  it.effect("off: a calendar 7 hours old is a hit with no work after the answer, and at 12 hours it expires", () =>
    Effect.gen(function*() {
      // Unset, the literal `off`, and a typo; every other off value parses to the same `false` (above).
      for (const env of [{}, { KLIKO_PRECACHE: "off" }, { KLIKO_PRECACHE: "sometimes" }]) {
        const { ask, drain, asked } = yield* setup(env)
        assert.deepStrictEqual((yield* ask).outcomes, ["miss"])
        yield* drain
        yield* TestClock.adjust("7 hours")
        assert.deepStrictEqual(yield* ask, { outcomes: ["hit"], deferred: 0 }, JSON.stringify(env))
        yield* TestClock.adjust(Duration.sum(Duration.hours(5), Duration.minutes(1)))
        assert.deepStrictEqual((yield* ask).outcomes, ["miss"], JSON.stringify(env))
        yield* drain
        assert.strictEqual(yield* asked, 2)
      }
    }).pipe(Effect.scoped))

  it.effect("on: a calendar 7 hours old is a hit read again after the answer, so 18 hours on it is still a hit", () =>
    Effect.gen(function*() {
      const { ask, drain, asked } = yield* setup({ KLIKO_PRECACHE: "on" })
      yield* ask
      yield* drain
      yield* TestClock.adjust("7 hours")
      assert.deepStrictEqual(yield* ask, { outcomes: ["hit"], deferred: 1 })
      assert.strictEqual(yield* asked, 1, "the collector is not asked before the answer")
      yield* drain
      assert.strictEqual(yield* asked, 2, "but after it")
      yield* TestClock.adjust("11 hours")
      assert.deepStrictEqual((yield* ask).outcomes, ["hit"])
      // Freshness is still 12 hours: a calendar not asked about for longer is read again before the answer.
      yield* drain
      yield* TestClock.adjust(Duration.sum(Duration.hours(12), Duration.minutes(1)))
      assert.deepStrictEqual((yield* ask).outcomes, ["miss"])
    }).pipe(Effect.scoped))

  it("adds no Cron Trigger: the Worker has no scheduled handler, on or off", () => {
    const worker = readFileSync(join(import.meta.dirname, "..", "src", "worker.ts"), "utf8")
    assert.notMatch(worker, /\bcron\b|CronEventSource|scheduled/i)
  })
})
