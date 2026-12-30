/**
 * The kept page (`pages.ts`, 30 seconds, at most 32) under questions that overlap: finds and calendar reads at the
 * same time and one after another, for one address, two units at one number and different addresses, with a caller
 * interrupted and a failure in between. Every request is held a second (`TestClock`), so questions asked together
 * are in flight together.
 *
 * What must hold: a calendar is always the page of the address asked for, never another home's; a page still being
 * read is never joined, so callers asking at once each read their own (four requests each); a finished page is
 * read by the next question without a request; an interrupted or failed read keeps nothing.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, type Collector, PlainDate, type PickupSchedule, Testing as CoreTesting } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import { TestClock } from "effect/testing"
import { Omrin, Registry, type Testing, toCollector } from "../src/index.ts"
import { isResult, site } from "./helpers.ts"

const testEntry: Registry.Registry = { ...Registry.registry, served: [CoreTesting.testMunicipality], excluded: [] }
const collector = Effect.map(Effect.service(Omrin), (api) => toCollector(testEntry, api))
const year = { from: PlainDate.firstOfYear(2027), to: PlainDate.lastOfYear(2027) }
const id = (value: string) => Address.AddressId.make(value)

/** A home whose only pickup in 2027 is its own day, so a calendar names the home it was read for. */
const home = (houseNumber: number, day: string, unit: { readonly houseLetter?: string; readonly addition?: string } = {}): Testing.FakeHome => ({
  postCode: "0000ZZ",
  houseNumber,
  ...unit,
  street: "Teststraat",
  city: "TESTDORP",
  years: { "2026": { "Sortibak": ["2026-12-07"] }, "2027": { "Sortibak": [day] } }
})

const unitA1 = home(2, "2027-01-06", { houseLetter: "A", addition: "1" })
const unitA2 = home(2, "2027-01-07", { houseLetter: "A", addition: "2" })
const first = home(11, "2027-01-04")
const second = home(12, "2027-01-05")
const homes: ReadonlyArray<Testing.FakeHome> = [first, second, unitA1, unitA2]

const queryOf = (h: Testing.FakeHome) =>
  Effect.orDie(Address.toQuery({
    postCode: h.postCode,
    houseNumber: h.houseNumber,
    ...(h.houseLetter === undefined ? {} : { houseLetter: h.houseLetter }),
    ...(h.addition === undefined ? {} : { addition: h.addition })
  }))
const idOf = (h: Testing.FakeHome) => id(`0000ZZ:${h.houseNumber}:${h.houseLetter ?? ""}:${h.addition ?? ""}`)
const daysOf = (schedules: ReadonlyArray<PickupSchedule>): ReadonlyArray<string> => Arr.flatMap(schedules, (s) => s.dates)
const dayOf = (h: Testing.FakeHome): ReadonlyArray<string> => h.years["2027"]?.["Sortibak"] ?? []

/** Every request held a second, so questions asked together overlap. */
const held = (all: ReadonlyArray<Testing.FakeHome> = homes, override?: Parameters<typeof site>[0]) =>
  site(override, all, undefined, undefined, () => Effect.sleep("1 second"))

/** Runs `effects` at once, moving the clock a second at a time until all are done (kept pages take no time). */
const together = <A, E>(effects: ReadonlyArray<Effect.Effect<A, E>>) =>
  Effect.gen(function*() {
    const fibers = yield* Effect.forEach(effects, (effect) => Effect.forkChild(effect))
    const done = Effect.sync(() => Arr.every(fibers, (fiber) => fiber.pollUnsafe() !== undefined))
    // Let them run first: a kept page is read without the clock moving.
    for (let turn = 0; turn < 10 && !(yield* done); turn++) yield* Effect.yieldNow
    while (!(yield* done)) yield* TestClock.adjust("1 second")
    return yield* Effect.forEach(fibers, (fiber) => Fiber.join(fiber))
  })

const find = (c: Collector.WasteCollector, h: Testing.FakeHome) =>
  Effect.flatMap(queryOf(h), (q) => Effect.map(c.findAddresses(q), (found) => Arr.map(found, (a) => a.id)))
const read = (c: Collector.WasteCollector, h: Testing.FakeHome) => Effect.map(c.schedules({ addressId: idOf(h), ...year }), daysOf)

describe("the kept page under overlapping questions", () => {
  it.effect("two finds of one address at once each read it (eight requests); the calendar after them costs none", () =>
    Effect.gen(function*() {
      const { layer, seen } = yield* held()
      const result = yield* Effect.gen(function*() {
        const c = yield* collector
        const found = yield* together([find(c, first), find(c, first)])
        const afterFinds = (yield* seen).length
        const days = yield* read(c, first)
        return { found, afterFinds, days, afterRead: (yield* seen).length }
      }).pipe(Effect.provide(layer))
      assert.deepStrictEqual(result.found, [[idOf(first)], [idOf(first)]])
      assert.deepStrictEqual({ finds: result.afterFinds, read: result.afterRead - result.afterFinds }, { finds: 8, read: 0 })
      assert.deepStrictEqual(result.days, dayOf(first))
    }))

  it.effect("two calendar reads of a home not kept yet, at once: never joined, each reads its own session (eight requests)", () =>
    Effect.gen(function*() {
      const { layer, seen } = yield* held()
      const days = yield* Effect.provide(Effect.flatMap(collector, (c) => together([read(c, first), read(c, first)])), layer)
      assert.deepStrictEqual(days, [dayOf(first), dayOf(first)])
      assert.lengthOf(yield* seen, 8)
    }))

  it.effect("a find and a calendar read of one address at once: the read does not wait for the find, it reads its own session", () =>
    Effect.gen(function*() {
      const { layer, seen } = yield* held()
      const [found, days] = yield* Effect.provide(Effect.flatMap(collector, (c) => together<unknown, unknown>([find(c, first), read(c, first)])), layer)
      assert.deepStrictEqual(found, [idOf(first)])
      assert.deepStrictEqual(days, dayOf(first))
      assert.lengthOf(yield* seen, 8)
    }))

  it.effect("two units at one number, found and read at once: each calendar is its own unit's, from its own kept page", () =>
    Effect.gen(function*() {
      const { layer, seen } = yield* held()
      const result = yield* Effect.gen(function*() {
        const c = yield* collector
        yield* together([find(c, unitA1), find(c, unitA2)])
        const afterFinds = (yield* seen).length
        const days = yield* together([read(c, unitA1), read(c, unitA2), read(c, unitA2), read(c, unitA1)])
        return { afterFinds, days, reads: (yield* seen).length - afterFinds }
      }).pipe(Effect.provide(layer))
      assert.deepStrictEqual(result.days, [dayOf(unitA1), dayOf(unitA2), dayOf(unitA2), dayOf(unitA1)])
      assert.deepStrictEqual({ finds: result.afterFinds, reads: result.reads }, { finds: 8, reads: 0 })
    }))

  it.effect("different addresses one after another, then read in another order: each its own page, no request for the reads", () =>
    Effect.gen(function*() {
      const { layer, seen } = yield* held()
      const result = yield* Effect.gen(function*() {
        const c = yield* collector
        for (const h of homes) yield* together([find(c, h)])
        const afterFinds = (yield* seen).length
        const days = yield* Effect.forEach(Arr.reverse(homes), (h) => Effect.map(together([read(c, h)]), ([d]) => d))
        return { afterFinds, days, reads: (yield* seen).length - afterFinds }
      }).pipe(Effect.provide(layer))
      assert.deepStrictEqual(result.days, Arr.map(Arr.reverse(homes), dayOf))
      assert.deepStrictEqual({ finds: result.afterFinds, reads: result.reads }, { finds: 16, reads: 0 })
    }))

  it.effect("different addresses found and read all at once: every calendar is its own home's", () =>
    Effect.gen(function*() {
      const { layer } = yield* held()
      const days = yield* Effect.provide(
        Effect.flatMap(collector, (c) => together(Arr.flatMap(homes, (h) => [Effect.andThen(find(c, h), read(c, h)), read(c, h)]))),
        layer
      )
      assert.deepStrictEqual(days, Arr.flatMap(homes, (h) => [dayOf(h), dayOf(h)]))
    }))

  it.effect("one of two finds at once interrupted mid-read: the other is found and kept, and the calendar after it costs no request", () =>
    Effect.gen(function*() {
      const { layer, seen } = yield* held()
      const result = yield* Effect.gen(function*() {
        const c = yield* collector
        const cut = yield* Effect.forkChild(find(c, first))
        const kept = yield* Effect.forkChild(find(c, first))
        yield* TestClock.adjust("2 seconds")
        yield* Fiber.interrupt(cut)
        yield* TestClock.adjust("10 seconds")
        const found = yield* Fiber.join(kept)
        const before = (yield* seen).length
        const days = yield* read(c, first)
        return { found, days, read: (yield* seen).length - before }
      }).pipe(Effect.provide(layer))
      assert.deepStrictEqual(result.found, [idOf(first)])
      assert.deepStrictEqual(result.days, dayOf(first))
      assert.strictEqual(result.read, 0)
    }))

  it.effect("a find interrupted before its result page arrives keeps nothing: the calendar is read in a session of its own", () =>
    Effect.gen(function*() {
      const { layer, seen } = yield* held()
      const result = yield* Effect.gen(function*() {
        const c = yield* collector
        const cut = yield* Effect.forkChild(find(c, first))
        // Requests go out at 0, 1 and 2 s; the result page would at 3 s.
        yield* TestClock.adjust("2500 millis")
        yield* Fiber.interrupt(cut)
        const before = (yield* seen).length
        const reading = yield* Effect.forkChild(read(c, first))
        yield* TestClock.adjust("10 seconds")
        const days = yield* Fiber.join(reading)
        return { days, before, read: (yield* seen).length - before }
      }).pipe(Effect.provide(layer))
      assert.isBelow(result.before, 4, "interrupted before its result page was read")
      assert.deepStrictEqual(result.days, dayOf(first))
      assert.strictEqual(result.read, 4)
    }))

  it.effect("a failure in between keeps nothing and drops nothing: the failed home is read again, the found one is still kept", () =>
    Effect.gen(function*() {
      // The second find's result page (its fourth request, the eighth in all) fails, then a repeat of the first find's.
      const failing = new Set([8, 12])
      const { layer, seen } = yield* held(homes, (_, url, n) => failing.has(n) && isResult(url) ? Option.some({ status: 503 }) : Option.none())
      const result = yield* Effect.gen(function*() {
        const c = yield* collector
        const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.result(together([effect]))
        yield* run(find(c, first))
        const failed = yield* run(find(c, second))
        const again = yield* run(find(c, first))
        const before = (yield* seen).length
        const keptDays = yield* run(read(c, first))
        const keptCost = (yield* seen).length - before
        const ownDays = yield* run(read(c, second))
        return { failed: failed._tag, again: again._tag, keptDays, keptCost, ownCost: (yield* seen).length - before - keptCost, ownDays }
      }).pipe(Effect.provide(layer))
      assert.deepStrictEqual(
        { failed: result.failed, again: result.again, keptCost: result.keptCost, ownCost: result.ownCost },
        { failed: "Failure", again: "Failure", keptCost: 0, ownCost: 4 }
      )
      assert.deepStrictEqual(Result.getOrUndefined(result.keptDays), [dayOf(first)])
      assert.deepStrictEqual(Result.getOrUndefined(result.ownDays), [dayOf(second)])
    }))

  it.effect("40 homes found at once keep 32 pages: the 32 found last are read without a request, the other 8 afresh, each its own", () =>
    Effect.gen(function*() {
      const many = Arr.makeBy(40, (i) => home(101 + i, PlainDate.addDays(PlainDate.firstOfYear(2027), i)))
      const { layer, seen } = yield* held(many)
      const result = yield* Effect.gen(function*() {
        const c = yield* collector
        // All in flight together, each a millisecond after the one before, so they are kept in that order.
        yield* together(Arr.map(many, (h, i) => Effect.andThen(Effect.sleep(Duration.millis(i)), find(c, h))))
        const afterFinds = (yield* seen).length
        // Newest first, so reading a dropped page afresh never pushes out one not yet read.
        const reads = yield* Effect.forEach(Arr.reverse(many), (h) =>
          Effect.gen(function*() {
            const before = (yield* seen).length
            const days = yield* together([read(c, h)])
            return { days: days[0], free: (yield* seen).length === before }
          }))
        return { afterFinds, reads }
      }).pipe(Effect.provide(layer))
      assert.strictEqual(result.afterFinds, 160)
      assert.deepStrictEqual(Arr.map(result.reads, (r) => r.days), Arr.map(Arr.reverse(many), dayOf))
      assert.deepStrictEqual(Arr.map(result.reads, (r) => r.free), Arr.makeBy(40, (i) => i < 32))
    }))
})
