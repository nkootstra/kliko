/**
 * The SDK and its collectors over the in-memory portals: what a person sees
 * for an address, a unit with a letter or addition (never its bare number's
 * days), an address the portal does not know, across the turn of the year, a
 * municipality that lists some addresses only, and how the stream table and
 * the put-out rules shape the answer.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PickupType, PlainDate, Testing as CoreTesting } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import { collectors, KlikoGroep, Registry, type Testing, toCollector, toSchedules } from "../src/index.ts"
import { scripted } from "./helpers.ts"

const query = (input: Address.AddressInput) => Effect.orDie(Address.toQuery(input))
const id = (value: string) => Address.AddressId.make(value)
const range = (from: string, to: string) => ({ from: PlainDate.PlainDate.make(from), to: PlainDate.PlainDate.make(to) })
const [oudeIJsselstreek] = Registry.entries
const maassluis = Option.getOrThrow(Arr.findFirst(Registry.entries, (e) => e.id === "klikogroep-maassluis"))
const collector = Effect.map(Effect.service(KlikoGroep), (api) => toCollector(oudeIJsselstreek, api))
const flat = (schedules: ReadonlyArray<{ readonly type: PickupType.PickupType; readonly dates: ReadonlyArray<string> }>) =>
  Arr.map(schedules, (s) => ({ type: PickupType.key(s.type), dates: [...s.dates] }))

/** Maassluis, `unlisted` (the owner's decision of 20 December 2026), in the fake register's test municipality. */
const partly = {
  ...maassluis,
  served: [CoreTesting.testMunicipality],
  excluded: [],
  unlisted: [{
    municipality: CoreTesting.testMunicipality,
    listed: "homes with their own containers only",
    reason: "This home is not in the Gemeente Testgemeente's calendar. Ask the municipality.",
    note: "The calendar lists homes with their own containers only.",
    unitReason: "Kliko cannot tell from the Gemeente Testgemeente's answer which unit it is."
  }]
}
const unitReason = "Kliko cannot tell from the Gemeente Testgemeente's answer which unit it is."

describe("findAddresses", () => {
  it.effect("finds a plain address the register lists and the portal knows, with the register's street and town", () =>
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
    }).pipe(Effect.provide(KlikoGroep.layerTest())))

  it.effect("a unit with a letter or addition is not found, though its bare number has days: never the bare number's days", () =>
    Effect.gen(function*() {
      const c = yield* collector
      const [bare] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 2 }))
      assert.strictEqual(bare.id, id("0000ZZ:2"))
      for (const input of [{ houseNumber: 2, houseLetter: "A" }, { houseNumber: 4, houseLetter: "A", addition: "2" }]) {
        const error = yield* Effect.flip(c.findAddresses(yield* query({ postCode: "0000ZZ", ...input })))
        assert.strictEqual(error._tag, "AddressNotFound", JSON.stringify(input))
      }
    }).pipe(Effect.provide(KlikoGroep.layerTest())))

  it.effect("asks the portal nothing for a unit, or an address the register does not list exactly", () =>
    Effect.gen(function*() {
      const { layer, seen } = yield* scripted([{ json: { calendar: [] } }])
      const outcomes = yield* Effect.forEach(
        [{ houseNumber: 9 }, { houseNumber: 2, houseLetter: "A" }, { houseNumber: 1, houseLetter: "B" }, { houseNumber: 4, addition: "2" }, { houseNumber: 4, houseLetter: "A", addition: "2" }],
        (input) =>
          Effect.gen(function*() {
            const c = yield* collector
            return (yield* Effect.flip(c.findAddresses(yield* query({ postCode: "0000ZZ", ...input }))))._tag
          }).pipe(Effect.provide(layer))
      )
      assert.deepStrictEqual(outcomes, ["AddressNotFound", "AddressNotFound", "AddressNotFound", "AddressNotFound", "AddressNotFound"])
      assert.deepStrictEqual(yield* seen, [])
    }))

  it.effect("is not found where the register lists the address but the portal does not know it", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip((yield* collector).findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 3 })))
      assert.strictEqual(error._tag, "AddressNotFound")
    }).pipe(Effect.provide(KlikoGroep.layerTest())))

  it.effect("where a served municipality lists some addresses only, a real address the portal does not answer for is NotListed", () =>
    Effect.gen(function*() {
      const c = toCollector(partly, yield* KlikoGroep)
      const [listed] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 1 }))
      assert.strictEqual(listed.id, id("0000ZZ:1"))
      // 2 is unknown to Maassluis's portal; 2A is a unit; 9 is not a real address.
      const outcomes = yield* Effect.forEach([{ houseNumber: 2 }, { houseNumber: 2, houseLetter: "A" }, { houseNumber: 9 }], (input) =>
        Effect.gen(function*() {
          return (yield* Effect.flip(c.findAddresses(yield* query({ postCode: "0000ZZ", ...input }))))._tag
        }))
      assert.deepStrictEqual(outcomes, ["NotListed", "NotListed", "AddressNotFound"])
    }).pipe(Effect.provide(KlikoGroep.layerTest())))

  it.effect("an unknown address gets the municipality's reason, a unit the unit reason: Kliko cannot tell the unit apart", () =>
    Effect.gen(function*() {
      const c = toCollector(partly, yield* KlikoGroep)
      const reasonFor = (input: Omit<Address.AddressInput, "postCode">) =>
        Effect.gen(function*() {
          const error = yield* Effect.flip(c.findAddresses(yield* query({ postCode: "0000ZZ", ...input })))
          return error._tag === "NotListed" ? error.reason : error._tag
        })
      assert.strictEqual(yield* reasonFor({ houseNumber: 2 }), "This home is not in the Gemeente Testgemeente's calendar. Ask the municipality.")
      for (const input of [{ houseNumber: 2, houseLetter: "A" }, { houseNumber: 4, houseLetter: "A", addition: "2" }]) {
        assert.strictEqual(yield* reasonFor(input), unitReason, JSON.stringify(input))
      }
    }).pipe(Effect.provide(KlikoGroep.layerTest())))
})

describe("schedules", () => {
  it.effect("shows the portal's days per type, in Kliko's fixed order", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector).schedules({ addressId: id("0000ZZ:1"), ...range("2026-12-01", "2027-12-31") })
      assert.deepStrictEqual(Arr.map(got, (s) => PickupType.key(s.type)), ["GREEN", "GREY", "PACKAGES", "PAPER"])
    }).pipe(Effect.provide(KlikoGroep.layerTest())))

  it.effect("crosses the turn of the year and keeps only the range", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector).schedules({ addressId: id("0000ZZ:1"), ...range("2026-12-28", "2027-01-15") })
      assert.deepStrictEqual(flat(got), [
        { type: "GREEN", dates: ["2026-12-28", "2027-01-11"] },
        { type: "GREY", dates: ["2027-01-04"] },
        { type: "PACKAGES", dates: ["2026-12-29"] },
        { type: "PAPER", dates: ["2027-01-07"] }
      ])
    }).pipe(Effect.provide(KlikoGroep.layerTest())))

  it.effect("keeps several streams on one day, each day once, an unmapped code under its own name, codes matched exactly, and 29 February", () =>
    Effect.gen(function*() {
      const fake: Testing.FakeKlikoGroep = {
        calendars: {
          "454": {
            "0000ZZ:5": [
              { date: "2028-02-29", code: "gft+e" },
              { date: "2028-02-29", code: "papier", isException: true },
              { date: "2028-02-29", code: "kerstboom" },
              { date: "2028-02-29", code: "REST" },
              { date: "2028-12-05", code: "rest" }
            ]
          }
        },
        register: { "0000ZZ": [{ houseNumber: "5", houseLetter: "", addition: "", street: "Teststraat", city: "Testdorp", municipality: CoreTesting.testMunicipality.code }] }
      }
      const c = yield* Effect.provide(collector, KlikoGroep.layerTest(fake))
      const got = yield* c.schedules({ addressId: id("0000ZZ:5"), ...range("2028-02-01", "2028-03-31") })
      assert.deepStrictEqual(flat(got), [
        { type: "GREEN", dates: ["2028-02-29"] },
        { type: "PAPER", dates: ["2028-02-29"] },
        { type: "REST", dates: ["2028-02-29"] },
        { type: "kerstboom", dates: ["2028-02-29"] }
      ])
      const unknown = Arr.filter(got, (s) => PickupType.PickupType.guards.Unknown(s.type))
      assert.isTrue(Arr.every(unknown, (s) => s.putOut === undefined))
    }))

  it.effect("has none for a range in the past or past what the portal lists", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector).schedules({ addressId: id("0000ZZ:1"), ...range("2028-01-01", "2028-12-31") })
      assert.deepStrictEqual(got, [])
    }).pipe(Effect.provide(KlikoGroep.layerTest())))

  it("maps codes only through the entry's own table", () => {
    const got = toSchedules(maassluis, [
      { date: PlainDate.PlainDate.make("2027-01-04"), code: "GFT" },
      { date: PlainDate.PlainDate.make("2027-01-05"), code: "PMD" },
      { date: PlainDate.PlainDate.make("2027-01-06"), code: "rest" },
      { date: PlainDate.PlainDate.make("2027-01-07"), code: "OPK" }
    ])
    assert.deepStrictEqual(flat(got), [
      { type: "GREEN", dates: ["2027-01-04"] },
      { type: "PACKAGES", dates: ["2027-01-05"] },
      { type: "PAPER", dates: ["2027-01-07"] },
      { type: "rest", dates: ["2027-01-06"] }
    ])
    for (const schedule of Arr.filter(got, (s) => PickupType.isKerbside(s.type))) assert.strictEqual(schedule.putOut?.earliest, "20:00")
    assert.isUndefined(Arr.findFirst(got, (s) => PickupType.key(s.type) === "rest").pipe(Option.getOrThrow).putOut)
  })
})

describe("collectors", () => {
  it.effect("one per registry entry, each serving its municipality as unlisted, each crediting Kliko Groep", () =>
    Effect.gen(function*() {
      const all = yield* collectors
      assert.deepStrictEqual(Arr.map(all, (c) => c.id), ["klikogroep-oude-ijsselstreek", "klikogroep-maassluis"])
      assert.deepStrictEqual(Arr.map(all, (c) => Arr.map(c.coverage.served, (m) => m.code)), [["1509"], ["0556"]])
      assert.deepStrictEqual(Arr.map(all, (c) => Arr.map(c.coverage.unlisted ?? [], (u) => u.municipality.code)), [["1509"], ["0556"]])
      assert.deepStrictEqual(Arr.map(all, (c) => c.coverage.excluded.length), [0, 0])
      for (const c of all) assert.match(c.attribution ?? "", /Kliko Groep/)
    }).pipe(Effect.provide(KlikoGroep.layerTest())))
})
