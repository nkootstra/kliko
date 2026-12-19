/**
 * What a person sees, over the real SDK and the in-memory afvalwijzer: an
 * address the site knows is found with the street and town it names, an
 * address it refuses or names as another unit is "not found", the calendar
 * shows exactly the printed days of each published year in the range, an
 * address with no day is unavailable (never "no pickups"), and a name no rule
 * covers is "check with your collector".
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as TestClock from "effect/testing/TestClock"
import { Montferland, Registry, Testing, toCollector, toSchedules } from "../src/index.ts"

const DEC_14 = Date.UTC(2026, 11, 14, 9)
const [entry] = Registry.entries
const d = PlainDate.PlainDate.make

const collector = Effect.map(Effect.service(Montferland), (api) => toCollector(entry, api))

const find = (input: Address.AddressInput) =>
  Effect.gen(function*() {
    yield* TestClock.setTime(DEC_14)
    return yield* (yield* collector).findAddresses(yield* Effect.orDie(Address.toQuery(input)))
  })

const schedules = (input: Address.AddressInput, from: string, to: string) =>
  Effect.gen(function*() {
    const [found] = yield* find(input)
    return yield* (yield* collector).schedules({ addressId: found.id, from: d(from), to: d(to) })
  })

const outcome = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.map(() => "ok"), Effect.catch((e) => Effect.succeed(e._tag)))

const expected = (name: string, from: string, to: string) =>
  Arr.map(Arr.filter(Testing.defaultDays, (day) => day.name === name && day.date >= from && day.date <= to), (day) => d(day.date))

describe("findAddresses", () => {
  it.effect("finds a home with the street and town the site names", () =>
    Effect.gen(function*() {
      const [found] = yield* find({ postCode: "0000ZZ", houseNumber: "1" })
      assert.deepStrictEqual(
        { street: found.street, city: found.city, houseLetter: found.houseLetter, addition: found.addition },
        { street: "Teststraat", city: "Testdorp", houseLetter: null, addition: null }
      )
    }).pipe(Effect.provide(Montferland.layerTest())))

  it.effect("finds a letter unit and an addition, in any case", () =>
    Effect.gen(function*() {
      const [letter] = yield* find({ postCode: "0000ZZ", houseNumber: "2", houseLetter: "a" })
      const [addition] = yield* find({ postCode: "0000ZZ", houseNumber: "3", addition: "2" })
      assert.deepStrictEqual([letter.houseLetter, addition.addition], ["A", "2"])
    }).pipe(Effect.provide(Montferland.layerTest())))

  it.effect("an address the site refuses is not found", () =>
    Effect.gen(function*() {
      assert.strictEqual(yield* outcome(find({ postCode: "0000ZZ", houseNumber: "99" })), "AddressNotFound")
      assert.strictEqual(yield* outcome(find({ postCode: "0000ZZ", houseNumber: "2", houseLetter: "B" })), "AddressNotFound")
      assert.strictEqual(yield* outcome(find({ postCode: "0000ZZ", houseNumber: "2" })), "AddressNotFound")
    }).pipe(Effect.provide(Montferland.layerTest())))

  it.effect("a unit the site signs in but names as another unit is not found", () =>
    Effect.gen(function*() {
      assert.strictEqual(yield* outcome(find({ postCode: "0000ZZ", houseNumber: "6", houseLetter: "B" })), "AddressNotFound")
    }).pipe(Effect.provide(Montferland.layerTest())))
})

describe("schedules", () => {
  it.effect("shows exactly the printed days in the range, across both years", () =>
    Effect.gen(function*() {
      const list = yield* schedules({ postCode: "0000ZZ", houseNumber: "1" }, "2026-12-01", "2027-02-28")
      assert.deepStrictEqual(Arr.map(list, (s) => PickupType.key(s.type)), ["GREEN", "GREY", "PACKAGES", "PAPER"])
      const byKey = Object.fromEntries(Arr.map(list, (s) => [PickupType.key(s.type), s.dates]))
      assert.deepStrictEqual(byKey["GREEN"], expected("GFT afval", "2026-12-01", "2027-02-28"))
      assert.deepStrictEqual(byKey["PAPER"], expected("Papier", "2026-12-01", "2027-02-28"))
      assert.deepStrictEqual(byKey["GREY"], expected("Restafval", "2026-12-01", "2027-02-28"))
      assert.deepStrictEqual(byKey["PACKAGES"], expected("PMD", "2026-12-01", "2027-02-28"))
    }).pipe(Effect.provide(Montferland.layerTest())))

  it.effect("a unit gets its own calendar", () =>
    Effect.gen(function*() {
      const list = yield* schedules({ postCode: "0000ZZ", houseNumber: "3", addition: "2" }, "2027-01-01", "2027-12-31")
      assert.strictEqual(Arr.flatMap(list, (s) => s.dates).length, Arr.filter(Testing.defaultDays, (day) => day.date.startsWith("2027")).length)
    }).pipe(Effect.provide(Montferland.layerTest())))

  it.effect("a year the site has no tab for adds nothing: the days stop where the calendar does", () =>
    Effect.gen(function*() {
      const list = yield* schedules({ postCode: "0000ZZ", houseNumber: "1" }, "2027-12-01", "2028-03-31")
      const last = Arr.reduce(Arr.flatMap(list, (s) => s.dates), "", (a, b) => (b > a ? b : a))
      assert.isTrue(last <= "2027-12-31" && last >= "2027-12-01")
    }).pipe(Effect.provide(Montferland.layerTest())))

  it.effect("a known address with no printed day is unavailable, never 'no pickups'", () =>
    Effect.gen(function*() {
      const failure = yield* schedules({ postCode: "0000ZZ", houseNumber: "4" }, "2026-12-01", "2027-12-31").pipe(Effect.flip)
      assert.strictEqual(failure._tag, "CollectorUnavailable")
      assert.isTrue(failure._tag === "CollectorUnavailable" && !failure.transient)
      assert.strictEqual(failure._tag === "CollectorUnavailable" ? failure.reason : failure._tag, "notPublished")
    }).pipe(Effect.provide(Montferland.layerTest())))

  it.effect("an address the site no longer knows is unavailable as gone, never 'no pickups'", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_14)
      const id = Address.AddressId.make("0000ZZ:9::")
      const failure = yield* (yield* collector).schedules({ addressId: id, from: d("2026-12-01"), to: d("2027-12-31") }).pipe(Effect.flip)
      assert.deepStrictEqual(
        failure._tag === "CollectorUnavailable" ? [failure.reason, failure.transient] : [failure._tag],
        ["addressGone", false]
      )
    }).pipe(Effect.provide(Montferland.layerTest())))

  it.effect("a range past every published year is unavailable, never 'no pickups'", () =>
    Effect.gen(function*() {
      const failure = yield* schedules({ postCode: "0000ZZ", houseNumber: "1" }, "2028-01-01", "2028-03-31").pipe(Effect.flip)
      assert.strictEqual(failure._tag, "CollectorUnavailable")
    }).pipe(Effect.provide(Montferland.layerTest())))

  it.effect("a name no rule covers is 'check with your collector', under its own name", () =>
    Effect.gen(function*() {
      const list = yield* schedules({ postCode: "0000ZZ", houseNumber: "5" }, "2027-01-01", "2027-01-31")
      const unknown = Arr.filter(list, (s) => PickupType.PickupType.guards.Unknown(s.type))
      assert.deepStrictEqual(Arr.map(unknown, (s) => [PickupType.key(s.type), s.dates]), [["Kerstbomen", [d("2027-01-09")]]])
      assert.isFalse(Arr.some(unknown, (s) => PickupType.isKerbside(s.type)))
    }).pipe(Effect.provide(Montferland.layerTest())))
})

describe("toSchedules", () => {
  it("groups by type, each day once, in date order", () => {
    const list = toSchedules(entry, [
      { date: d("2027-01-05"), name: "Papier" },
      { date: d("2027-01-04"), name: "Papier" },
      { date: d("2027-01-04"), name: "Papier" },
      { date: d("2027-01-04"), name: "PMD" }
    ])
    assert.deepStrictEqual(Arr.map(list, (s) => [PickupType.key(s.type), s.dates]), [
      ["PACKAGES", [d("2027-01-04")]],
      ["PAPER", [d("2027-01-04"), d("2027-01-05")]]
    ])
  })
})
