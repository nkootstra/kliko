/**
 * The SDK and its collectors over the in-memory Straatbeeld: what a person
 * sees for an address, with letters and additions, a postcode Straatbeeld has
 * no calendar for, across the turn of the year, and how the collector's
 * put-out rules and the stream table shape the answer.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { collectors, Registry, Straatbeeld, type Testing, toCollector, toSchedules } from "../src/index.ts"
import { scripted } from "./helpers.ts"

const query = (input: Address.AddressInput) => Effect.orDie(Address.toQuery(input))
const id = (value: string) => Address.AddressId.make(value)
const range = (from: string, to: string) => ({ from: PlainDate.PlainDate.make(from), to: PlainDate.PlainDate.make(to) })
const [drimmelen] = Registry.entries
const collector = Effect.map(Effect.service(Straatbeeld), (api) => toCollector(drimmelen, api))
const flat = (schedules: ReadonlyArray<{ readonly type: PickupType.PickupType; readonly dates: ReadonlyArray<string> }>) =>
  Arr.map(schedules, (s) => ({ type: PickupType.key(s.type), dates: [...s.dates] }))

describe("findAddresses", () => {
  it.effect("finds a plain address the register lists, with the register's street and town", () =>
    Effect.gen(function*() {
      const [address] = yield* (yield* collector).findAddresses(yield* query({ postCode: "0000 zz", houseNumber: 1 }))
      assert.deepStrictEqual(address, {
        id: id("0000ZZ:1"),
        street: "Teststraat",
        houseNumber: "1",
        houseLetter: null,
        addition: null,
        postCode: "0000ZZ",
        city: "Testdorp"
      })
    }).pipe(Effect.provide(Straatbeeld.layerTest())))

  it.effect("never answers a unit with a letter or addition, though Straatbeeld would give the postcode's days", () =>
    Effect.gen(function*() {
      const c = yield* collector
      const [bare] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 2 }))
      assert.strictEqual(bare.id, "0000ZZ:2")
      // 2A and 4A-2 are in the register; Straatbeeld can't tell them from 2 and 4.
      for (const input of [{ houseNumber: 2, houseLetter: "A" }, { houseNumber: 4, houseLetter: "A", addition: "2" }]) {
        const error = yield* Effect.flip(c.findAddresses(yield* query({ postCode: "0000ZZ", ...input })))
        assert.strictEqual(error._tag, "AddressNotFound", JSON.stringify(input))
      }
    }).pipe(Effect.provide(Straatbeeld.layerTest())))

  it.effect("asks Straatbeeld nothing for an address the register does not list, or a unit", () =>
    Effect.gen(function*() {
      const { layer, seen } = yield* scripted([{ json: { collections: [] } }])
      const outcomes = yield* Effect.forEach(
        [{ houseNumber: 9 }, { houseNumber: 1, houseLetter: "B" }, { houseNumber: 4, addition: "2" }, { houseNumber: 2, houseLetter: "A" }],
        (input) =>
          Effect.gen(function*() {
            const c = yield* collector
            return (yield* Effect.flip(c.findAddresses(yield* query({ postCode: "0000ZZ", ...input }))))._tag
          }).pipe(Effect.provide(layer))
      )
      assert.deepStrictEqual(outcomes, ["AddressNotFound", "AddressNotFound", "AddressNotFound", "AddressNotFound"])
      assert.deepStrictEqual(yield* seen, [])
    }))

  it.effect("is not found where the register lists the address but Straatbeeld has no calendar for its postcode", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip((yield* collector).findAddresses(yield* query({ postCode: "0070ZZ", houseNumber: 1 })))
      assert.strictEqual(error._tag, "AddressNotFound")
    }).pipe(Effect.provide(Straatbeeld.layerTest())))
})

describe("schedules", () => {
  it.effect("shows Straatbeeld's days per type, in Kliko's fixed order, with Drimmelen's put-out rule", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector).schedules({ addressId: id("0000ZZ:1"), ...range("2026-12-01", "2027-12-31") })
      assert.deepStrictEqual(Arr.map(got, (s) => PickupType.key(s.type)), ["GREEN", "GREY", "PACKAGES", "PAPER"])
      for (const schedule of got) {
        assert.deepStrictEqual(schedule.putOut, {
          from: "EveningBefore",
          instruction: "Zorg ervoor dat uw afval voor 7.00 uur aan de straat staat met de handvatten naar de straat gekeerd."
        })
      }
    }).pipe(Effect.provide(Straatbeeld.layerTest())))

  it.effect("crosses the turn of the year and keeps only the range", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector).schedules({ addressId: id("0000ZZ:3"), ...range("2026-12-28", "2027-01-15") })
      assert.deepStrictEqual(flat(got), [
        { type: "GREEN", dates: ["2027-01-04"] },
        { type: "GREY", dates: ["2026-12-28", "2027-01-11"] },
        { type: "PACKAGES", dates: ["2026-12-29", "2027-01-12"] },
        { type: "PAPER", dates: ["2027-01-14"] }
      ])
    }).pipe(Effect.provide(Straatbeeld.layerTest())))

  it.effect("keeps several streams on one day, each day once, an unmapped stream under its own name, and 29 February", () =>
    Effect.gen(function*() {
      const fake: Testing.FakeStraatbeeld = {
        schedules: {
          "0000ZZ": [
            { date: "2028-02-29", name: "gft" },
            { date: "2028-02-29", name: "papier" },
            { date: "2028-02-29", name: "kerstboom" },
            { date: "2028-02-29", name: "gft" }
          ]
        },
        register: { "0000ZZ": [{ houseNumber: "5", houseLetter: "", addition: "", street: "Teststraat", city: "Testdorp" }] }
      }
      const c = yield* Effect.provide(collector, Straatbeeld.layerTest(fake))
      const got = yield* c.schedules({ addressId: id("0000ZZ:5"), ...range("2028-02-01", "2028-03-31") })
      assert.deepStrictEqual(flat(got), [
        { type: "GREEN", dates: ["2028-02-29"] },
        { type: "PAPER", dates: ["2028-02-29"] },
        { type: "kerstboom", dates: ["2028-02-29"] }
      ])
      const unknown = Arr.filter(got, (s) => PickupType.PickupType.guards.Unknown(s.type))
      assert.isTrue(Arr.every(unknown, (s) => s.putOut === undefined))
    }))

  it.effect("has none for a range in the past or outside what Straatbeeld lists", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector).schedules({ addressId: id("0000ZZ:1"), ...range("2028-01-01", "2028-12-31") })
      assert.deepStrictEqual(got, [])
    }).pipe(Effect.provide(Straatbeeld.layerTest())))

  it("maps names only through the entry's own table", () => {
    const got = toSchedules(drimmelen, [
      { date: PlainDate.PlainDate.make("2027-01-04"), name: "rest" },
      { date: PlainDate.PlainDate.make("2027-01-05"), name: "pbd" },
      { date: PlainDate.PlainDate.make("2027-01-06"), name: "glas" }
    ])
    assert.deepStrictEqual(flat(got), [
      { type: "GREY", dates: ["2027-01-04"] },
      { type: "PACKAGES", dates: ["2027-01-05"] },
      { type: "glas", dates: ["2027-01-06"] }
    ])
  })
})

describe("collectors", () => {
  it.effect("one per registry entry; Drimmelen is only listed as left out until its next year is published", () =>
    Effect.gen(function*() {
      const all = yield* collectors
      assert.deepStrictEqual(Arr.map(all, (c) => c.id), ["drimmelen"])
      const [c] = all
      assert.deepStrictEqual(c.coverage.served, [])
      assert.deepStrictEqual(Arr.map(c.coverage.excluded, (e) => e.municipality.code), ["1719"])
      assert.match(c.attribution ?? "", /Straatbeeld/)
    }).pipe(Effect.provide(Straatbeeld.layerTest())))
})
