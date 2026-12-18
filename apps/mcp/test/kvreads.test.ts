/**
 * How many times one tool call reaches KV, over the real wire protocol and
 * the production wiring (sealed cache, every collector). Each KV read is a
 * network round trip in the Worker, so these counts are a latency budget:
 * the test fails when a change adds one.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Context from "effect/Context"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as KeyValueStore from "effect/persistence/KeyValueStore"
import * as Ref from "effect/Ref"
import { TestClock } from "effect/testing"
import { Calendar, type Collector, Municipality, PlainDate, PostCode, ResponseCache, Testing } from "@kliko/core"
import * as HttpEffect from "effect/http/HttpEffect"
import * as Option from "effect/Option"
import { makeHttpEffect } from "../src/Server.ts"
import * as Settings from "../src/Settings.ts"
import { GuestLimiter } from "../src/Server.ts"
import { Rd4, Testing as Rd4Testing } from "@kliko/rd4"
import * as HttpClient from "effect/http/HttpClient"
import { calendarWith, connect, rd4Homes, serve, settings } from "./harness.ts"

const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))

interface Counts {
  readonly reads: number
  readonly writes: number
}

/** An in-memory KV that counts its reads and writes. */
const countingStore = Effect.gen(function*() {
  const counts = yield* Ref.make<Counts>({ reads: 0, writes: 0 })
  const inner = Context.get(yield* Layer.build(KeyValueStore.layerMemory), KeyValueStore.KeyValueStore)
  const store = KeyValueStore.KeyValueStore.of({
    ...inner,
    get: (key) => Effect.andThen(Ref.update(counts, (c) => ({ ...c, reads: c.reads + 1 })), inner.get(key)),
    set: (key, value) => Effect.andThen(Ref.update(counts, (c) => ({ ...c, writes: c.writes + 1 })), inner.set(key, value))
  })
  const take = Ref.getAndSet(counts, { reads: 0, writes: 0 })
  return { layer: Layer.succeed(KeyValueStore.KeyValueStore, store), take }
})

const address = { postcode: "0000ZZ", house_number: 1 }

/** Every tool, with the arguments it needs besides the address. */
const TOOLS: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
  ["lookup_address", {}],
  ["get_upcoming_pickups", { days: 14 }],
  ["get_next_pickup", {}],
  ["get_pickups_on_date", { date: "2027-01-02" }],
  ["get_pickup_calendar", { months: 3 }],
  ["get_bins_to_put_out", {}]
]

/** KV reads and writes per call: the first ever (nothing cached) and once the cache holds the address. */
const BUDGET: Readonly<Record<string, { readonly cold: Counts; readonly warm: Counts }>> = {
  lookup_address: { cold: { reads: 2, writes: 2 }, warm: { reads: 2, writes: 0 } },
  get_upcoming_pickups: { cold: { reads: 3, writes: 3 }, warm: { reads: 3, writes: 0 } },
  get_next_pickup: { cold: { reads: 3, writes: 3 }, warm: { reads: 3, writes: 0 } },
  get_pickups_on_date: { cold: { reads: 3, writes: 3 }, warm: { reads: 3, writes: 0 } },
  get_pickup_calendar: { cold: { reads: 3, writes: 3 }, warm: { reads: 3, writes: 0 } },
  get_bins_to_put_out: { cold: { reads: 3, writes: 3 }, warm: { reads: 3, writes: 0 } }
}

describe("KV round trips per tool call", () => {
  for (const [name, args] of TOOLS) {
    it.effect(`${name} stays within its budget`, () =>
      Effect.gen(function*() {
        yield* at("2026-12-10T12:00:00Z")
        const kv = yield* countingStore
        const client = yield* connect(yield* serve({ calendar: calendarWith({ store: kv.layer }) }))
        const tool = (yield* client.listTools()).find((t) => t.name === name)!
        const ask = Effect.gen(function*() {
          const result = yield* client.callTool({ tool, arguments: { ...address, ...args } })
          assert.isFalse(result.isError ?? false, JSON.stringify(result.content))
          return yield* kv.take
        })
        const cold = yield* ask
        const warm = yield* ask
        assert.deepStrictEqual({ cold, warm }, BUDGET[name])
      }).pipe(Effect.scoped))
  }

  it.effect("keeps nothing between calls: 13 hours later the schedule window is fetched again", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T08:00:00Z")
      const kv = yield* countingStore
      const client = yield* connect(yield* serve({ calendar: calendarWith({ store: kv.layer }) }))
      const tool = (yield* client.listTools()).find((t) => t.name === "get_upcoming_pickups")!
      const ask = Effect.andThen(client.callTool({ tool, arguments: { ...address, days: 14 } }), kv.take)
      yield* ask
      assert.deepStrictEqual(yield* ask, { reads: 3, writes: 0 })
      yield* TestClock.adjust("13 hours")
      // The locator and address entries are fresh for 30 days; only the window is refetched and written.
      assert.deepStrictEqual(yield* ask, { reads: 3, writes: 1 })
    }).pipe(Effect.scoped))

  it.effect("defers each write from inside the request, where the Worker's waitUntil can see the event", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      // Stands in for Alchemy's per-event WorkerExecutionContext, which the Worker host provides around
      // each fetch and Cloudflare.waitUntil reads from the calling fiber.
      const Event = Context.Reference<Option.Option<string>>("test/Event", { defaultValue: () => Option.none() })
      const seen = yield* Ref.make<ReadonlyArray<Option.Option<string>>>([])
      const defer = (write: Effect.Effect<void>) =>
        Effect.andThen(Effect.flatMap(Effect.service(Event), (event) => Ref.update(seen, (all) => [...all, event])), write)
      // The Worker's detach (its `defer`): Alchemy's runInBackground runs the shared load with the caller's context
      // (`Effect.runPromiseWith`), so the writes it defers still see the event.
      const detach = (load: Effect.Effect<void>) =>
        Effect.flatMap(Effect.context<never>(), (context) =>
          Effect.sync(() => void Effect.runPromiseWith(context)(load)))
      const handler = yield* makeHttpEffect.pipe(
        Effect.provide(Layer.mergeAll(calendarWith({ defer, detach }), Settings.layerWith(settings()), GuestLimiter.unlimited))
      )
      const web = HttpEffect.toWebHandler(Effect.provideService(handler, Event, Option.some("this event")))
      const context = yield* Effect.context<never>()
      const client = yield* connect((request) => Effect.promise(() => web(request, context)))
      const tool = (yield* client.listTools()).find((t) => t.name === "get_upcoming_pickups")!
      const result = yield* client.callTool({ tool, arguments: { ...address, days: 14 } })
      assert.isFalse(result.isError ?? false, JSON.stringify(result.content))
      assert.deepStrictEqual(yield* Ref.get(seen), [Option.some("this event"), Option.some("this event"), Option.some("this event")])
    }).pipe(Effect.scoped))

  it.effect("a call across a dated switch reads both collectors' entries once", () =>
    Effect.gen(function*() {
      yield* at("2026-12-31T18:00:00Z")
      const muni = Testing.testMunicipality
      const day = (date: string) => PlainDate.PlainDate.make(date)
      const old = yield* Testing.makeFake({
        id: "old",
        name: "Old Collector",
        coverage: { served: [muni], excluded: [], handovers: [{ municipality: muni, lastDay: day("2026-12-31"), to: "New Collector" }] }
      })
      const fresh = yield* Testing.makeFake({
        id: "new",
        name: "New Collector",
        coverage: { served: [muni], excluded: [], starts: [{ municipality: muni, firstDay: day("2027-01-01") }] }
      })
      const kv = yield* countingStore
      const calendar = Calendar.layerOf(old, fresh).pipe(
        Layer.provide(ResponseCache.layer({ secret: settings().cacheSecret })),
        Layer.provide(Testing.layerLocator({ "0000ZZ": [muni] })),
        Layer.provide(kv.layer)
      )
      const client = yield* connect(yield* serve({ calendar }))
      const budgets: Record<string, unknown> = {}
      for (const [name, args] of TOOLS) {
        const tool = (yield* client.listTools()).find((t) => t.name === name)!
        const ask = Effect.gen(function*() {
          const result = yield* client.callTool({ tool, arguments: { ...address, ...args } })
          assert.isFalse(result.isError ?? false, JSON.stringify(result.content))
          return yield* kv.take
        })
        yield* ask
        budgets[name] = yield* ask
      }
      // Warm: the postcode, then each collector's candidates and window, every entry once.
      assert.deepStrictEqual(budgets, {
        lookup_address: { reads: 2, writes: 0 },
        get_upcoming_pickups: { reads: 5, writes: 0 },
        get_next_pickup: { reads: 5, writes: 0 },
        get_pickups_on_date: { reads: 5, writes: 0 },
        get_pickup_calendar: { reads: 5, writes: 0 },
        get_bins_to_put_out: { reads: 5, writes: 0 }
      })
    }).pipe(Effect.scoped))
})

describe("KV round trips after a deploy that changes a collector's rules", () => {
  it.effect("costs each address of that collector one cold call (two upstream requests, two writes), no extra read", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T08:00:00Z")
      const kv = yield* countingStore
      const one = (collector: Collector.WasteCollector, other: Collector.WasteCollector) =>
        Effect.gen(function*() {
          const calendar = Calendar.layerOf(collector, other).pipe(
            Layer.provide(ResponseCache.layer({ secret: settings().cacheSecret })),
            Layer.provide(Testing.layerLocator({ "0000ZZ": [Testing.testMunicipality], "0000ZY": [elsewhere] })),
            Layer.provide(kv.layer)
          )
          const client = yield* connect(yield* serve({ calendar }))
          const tool = (yield* client.listTools()).find((t) => t.name === "get_upcoming_pickups")!
          const ask = (postcode: string) =>
            Effect.gen(function*() {
              const result = yield* client.callTool({ tool, arguments: { postcode, house_number: 1, days: 14 } })
              assert.isFalse(result.isError ?? false, JSON.stringify(result.content))
              return yield* kv.take
            })
          return { changed: yield* ask("0000ZZ"), unchanged: yield* ask("0000ZY") }
        })
      const elsewhere = Municipality.make("9998", "Andergemeente")
      const other = (cacheVersion: string) =>
        Testing.makeFake({
          id: "other",
          cacheVersion,
          coverage: { served: [elsewhere], excluded: [] },
          entries: Testing.sampleEntries.map((entry) => ({
            ...entry,
            address: { ...entry.address, postCode: PostCode.make("0000ZY") }
          }))
        })
      yield* one(yield* Testing.makeFake({ cacheVersion: "1" }), yield* other("1"))
      const after = yield* Testing.makeFake({ cacheVersion: "2" })
      const unchanged = yield* other("1")
      const counts = yield* one(after, unchanged)
      assert.deepStrictEqual(counts, {
        changed: { reads: 3, writes: 2 },
        unchanged: { reads: 3, writes: 0 }
      }, "the changed collector's address and window are written again; the postcode entry and the other collector stay")
      assert.deepStrictEqual([(yield* after.calls).findAddresses, (yield* after.calls).schedules], [1, 1])
      assert.deepStrictEqual([(yield* unchanged.calls).findAddresses, (yield* unchanged.calls).schedules], [0, 0])
    }).pipe(Effect.scoped))
})

describe("upstream requests per cold tool call", () => {
  /** Rd4's in-memory API over an HttpClient that records the calendar year of every request. */
  const yearsAsked = Effect.gen(function*() {
    const years = yield* Ref.make<ReadonlyArray<string>>([])
    const layer = Rd4.layerWith({}).pipe(
      Layer.provide(Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request, url) =>
          Effect.andThen(
            Ref.update(years, (all) => [...all, url.searchParams.get("year") ?? "none"]),
            Rd4Testing.respond(rd4Homes)(request, url)
          ))
      ))
    )
    return { layer, years: Ref.get(years) }
  })

  const coldUpcoming = (iso: string) =>
    Effect.gen(function*() {
      yield* at(iso)
      const rd4 = yield* yearsAsked
      const client = yield* connect(yield* serve({ calendar: calendarWith({ rd4: rd4.layer }) }))
      const tool = (yield* client.listTools()).find((t) => t.name === "get_upcoming_pickups")!
      const result = yield* client.callTool({ tool, arguments: { postcode: "0010ZZ", house_number: 1, days: 14 } })
      assert.isFalse(result.isError ?? false, JSON.stringify(result.content))
      return yield* rd4.years
    }).pipe(Effect.scoped)

  it.effect("in December a collector asked one year per request is not asked for the year after next", () =>
    Effect.gen(function*() {
      // The address check (this year), then the window's years: 2026 and 2027, never 2028 (was 2026, 2027, 2028).
      // The window reads this year from the address check's kept answer (Upstream.keepAnswers): 2026 once.
      assert.deepStrictEqual([...(yield* coldUpcoming("2026-12-15T12:00:00Z"))].sort(), ["2026", "2027"])
    }))

  it.effect("in January it still asks last year, for the look-back, and next year", () =>
    Effect.gen(function*() {
      // 2027 once: the address check's answer is kept for the window.
      assert.deepStrictEqual([...(yield* coldUpcoming("2027-01-15T12:00:00Z"))].sort(), ["2026", "2027", "2028"])
    }))
})
