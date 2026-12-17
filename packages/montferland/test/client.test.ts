/**
 * The SDK and its collector over the in-memory Montferland API: what a person
 * sees for an address, with letters and additions, an address the API does not
 * know, across the turn of the year, an answer with nothing from today on, and
 * how the fraction table shapes the answer.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as TestClock from "effect/testing/TestClock"
import { collectors, Montferland, NOT_CONFIGURED, Registry, type Testing, toCollector, toSchedules } from "../src/index.ts"
import { scripted } from "./helpers.ts"

const query = (input: Address.AddressInput) => Effect.orDie(Address.toQuery(input))
const id = (value: string) => Address.AddressId.make(value)
const range = (from: string, to: string) => ({ from: PlainDate.PlainDate.make(from), to: PlainDate.PlainDate.make(to) })
const [montferland] = Registry.entries
const collector = Effect.map(Effect.service(Montferland), (api) => toCollector(montferland, api))
const flat = (schedules: ReadonlyArray<{ readonly type: PickupType.PickupType; readonly dates: ReadonlyArray<string> }>) =>
  Arr.map(schedules, (s) => ({ type: PickupType.key(s.type), dates: [...s.dates] }))
const home = (suffix: string | null, entries: ReadonlyArray<Testing.FakeEntry>): Testing.FakeHome => ({ street: "Teststraat", city: "Testdorp", suffix, entries })
const setToday = (date: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(`${date}T12:00:00Z`)))

describe("findAddresses", () => {
  it.effect("finds a plain address with the API's street and town", () =>
    Effect.gen(function*() {
      const [address] = yield* (yield* collector).findAddresses(yield* query({ postCode: "0000 zz", houseNumber: 1 }))
      assert.deepStrictEqual(address, {
        id: id("0000ZZ:1::"),
        street: "Teststraat",
        houseNumber: "1",
        houseLetter: null,
        addition: null,
        postCode: "0000ZZ",
        city: "Testdorp"
      })
    }).pipe(Effect.provide(Montferland.layerTest())))

  it.effect("finds a unit with a letter under its own id", () =>
    Effect.gen(function*() {
      const [lettered] = yield* (yield* collector).findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "a" }))
      assert.deepStrictEqual([lettered.id, lettered.houseLetter, lettered.addition], [id("0000ZZ:2:A:"), "A", null])
    }).pipe(Effect.provide(Montferland.layerTest())))

  it.effect("is not found for an address the API does not know", () =>
    Effect.gen(function*() {
      const c = yield* collector
      for (const input of [{ houseNumber: 9 }, { houseNumber: 1, houseLetter: "B" }, { houseNumber: 2 }]) {
        const error = yield* Effect.flip(c.findAddresses(yield* query({ postCode: "0000ZZ", ...input })))
        assert.strictEqual(error._tag, "AddressNotFound", JSON.stringify(input))
      }
    }).pipe(Effect.provide(Montferland.layerTest())))

  it.effect("never takes another unit's answer: an echo that is not the unit asked for is not found", () =>
    Effect.gen(function*() {
      // The API answers 0000ZZ 3B with the bare number 3, and 3 with 3B.
      const fake: Testing.FakeMontferland = { homes: { "0000ZZ/3/B": home(null, []), "0000ZZ/3/": home("B", []) } }
      const c = yield* Effect.provide(collector, Montferland.layerTest(fake))
      for (const input of [{ houseNumber: 3, houseLetter: "B" }, { houseNumber: 3 }]) {
        const error = yield* Effect.flip(c.findAddresses(yield* query({ postCode: "0000ZZ", ...input })))
        assert.strictEqual(error._tag, "AddressNotFound", JSON.stringify(input))
      }
    }))

  it.effect("asks for a letter and an addition as one suffix", () =>
    Effect.gen(function*() {
      const fake: Testing.FakeMontferland = { homes: { "0000ZZ/4/A2": home("A2", []) } }
      const { layer, seen } = yield* scripted([{ montferland: fake }])
      const [both] = yield* Effect.gen(function*() {
        return yield* (yield* collector).findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 4, houseLetter: "A", addition: "2" }))
      }).pipe(Effect.provide(layer))
      assert.deepStrictEqual([both.id, both.houseLetter, both.addition], [id("0000ZZ:4:A:2"), "A", "2"])
      assert.deepStrictEqual(Arr.map(yield* seen, (s) => new URL(s.url).pathname), ["/api/v1/Garbage/0000ZZ/4/A2"])
    }))
})

describe("schedules", () => {
  it.effect("shows the API's days per type, in Kliko's fixed order", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector).schedules({ addressId: id("0000ZZ:1::"), ...range("2026-12-01", "2027-12-31") })
      assert.deepStrictEqual(Arr.map(got, (s) => PickupType.key(s.type)), ["GREEN", "GREY", "PACKAGES", "PAPER"])
      assert.isTrue(Arr.every(got, (s) => s.putOut === undefined), "Montferland publishes no put-out rule for every address")
    }).pipe(Effect.provide(Montferland.layerTest())))

  it.effect("crosses the turn of the year and keeps only the range", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector).schedules({ addressId: id("0000ZZ:1::"), ...range("2026-12-28", "2027-01-08") })
      assert.deepStrictEqual(flat(got), [
        { type: "GREEN", dates: ["2027-01-06"] },
        { type: "PACKAGES", dates: ["2027-01-04"] }
      ])
    }).pipe(Effect.provide(Montferland.layerTest())))

  it.effect("keeps several fractions on one day, each day once, an unmapped fraction as unverified, and 29 February", () =>
    Effect.gen(function*() {
      const fake: Testing.FakeMontferland = {
        homes: {
          "0000ZZ/5/": home(null, [
            { date: "2028-02-29", fraction: 2 },
            { date: "2028-02-29", fraction: 3 },
            { date: "2028-02-29", fraction: 11 },
            { date: "2028-02-29", fraction: 2 }
          ])
        }
      }
      const c = yield* Effect.provide(collector, Montferland.layerTest(fake))
      const got = yield* c.schedules({ addressId: id("0000ZZ:5::"), ...range("2028-02-01", "2028-03-31") })
      assert.deepStrictEqual(flat(got), [
        { type: "GREEN", dates: ["2028-02-29"] },
        { type: "PAPER", dates: ["2028-02-29"] },
        { type: "fraction 11", dates: ["2028-02-29"] }
      ])
      const unknown = Arr.filter(got, (s) => PickupType.PickupType.guards.Unknown(s.type))
      assert.isTrue(Arr.every(unknown, (s) => !PickupType.isKerbside(s.type)))
    }))

  it.effect("has none for a range outside what the API lists", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector).schedules({ addressId: id("0000ZZ:1::"), ...range("2028-01-01", "2028-12-31") })
      assert.deepStrictEqual(got, [])
    }).pipe(Effect.provide(Montferland.layerTest())))

  it.effect("is unavailable, never 'no pickups', when nothing from today on is listed", () =>
    Effect.gen(function*() {
      yield* setToday("2028-01-02")
      const error = yield* Effect.flip((yield* collector).schedules({ addressId: id("0000ZZ:1::"), ...range("2028-01-01", "2028-12-31") }))
      assert.strictEqual(error._tag, "CollectorUnavailable")
      assert.isFalse(error._tag === "CollectorUnavailable" && error.transient)
    }).pipe(Effect.provide(Montferland.layerTest())))

  it.effect("is unavailable when the API no longer knows the address, or answers for another unit", () =>
    Effect.gen(function*() {
      const gone = yield* Effect.flip(
        Effect.flatMap(collector, (c) => c.schedules({ addressId: id("0000ZZ:7::"), ...range("2026-12-01", "2027-12-31") }))
      ).pipe(Effect.provide(Montferland.layerTest()))
      assert.strictEqual(gone._tag, "CollectorUnavailable")
      const other = yield* Effect.flip(
        Effect.flatMap(collector, (c) => c.schedules({ addressId: id("0000ZZ:3::"), ...range("2026-12-01", "2027-12-31") }))
      ).pipe(Effect.provide(Montferland.layerTest({ homes: { "0000ZZ/3/": home("B", [{ date: "2027-01-04", fraction: 1 }]) } })))
      assert.strictEqual(other._tag, "CollectorUnavailable")
    }))

  it.effect("refuses an id it did not make", () =>
    Effect.gen(function*() {
      const exit = yield* Effect.exit((yield* collector).schedules({ addressId: id("0000ZZ:1"), ...range("2027-01-01", "2027-01-31") }))
      assert.isTrue(exit._tag === "Failure")
    }).pipe(Effect.provide(Montferland.layerTest())))

  it("maps fractions only through the entry's own table", () => {
    const got = toSchedules(montferland, [
      { date: PlainDate.PlainDate.make("2027-01-04"), fraction: 1 },
      { date: PlainDate.PlainDate.make("2027-01-05"), fraction: 10 },
      { date: PlainDate.PlainDate.make("2027-01-06"), fraction: 4 }
    ])
    assert.deepStrictEqual(flat(got), [
      { type: "GREY", dates: ["2027-01-04"] },
      { type: "PACKAGES", dates: ["2027-01-05"] },
      { type: "fraction 4", dates: ["2027-01-06"] }
    ])
  })
})

describe("collectors", () => {
  it.effect("one per registry entry, with Montferland and Zevenaar left out until proven", () =>
    Effect.gen(function*() {
      const all = yield* collectors
      assert.deepStrictEqual(Arr.map(all, (c) => c.id), ["montferland"])
      const [c] = all
      assert.deepStrictEqual(c.coverage.served, [])
      assert.deepStrictEqual(Arr.map(c.coverage.excluded, (e) => e.municipality.code), ["1955", "0299"])
      assert.match(c.attribution ?? "", /Montferland/)
    }).pipe(Effect.provide(Montferland.layerTest())))

  it.effect("are withdrawn without an API key, and ask nothing", () =>
    Effect.gen(function*() {
      const { layer, seen } = yield* scripted([{ json: {} }], undefined, Option.none())
      const [c] = yield* Effect.provide(collectors, layer)
      const error = yield* Effect.flip(c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 1 })))
      assert.strictEqual(error._tag, "CollectorUnavailable")
      assert.deepStrictEqual(yield* seen, [])
      assert.strictEqual(NOT_CONFIGURED, "Kliko has paused answers from this collector for now.")
    }))
})
