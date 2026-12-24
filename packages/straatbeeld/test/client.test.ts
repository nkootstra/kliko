/**
 * The SDK and its collectors over the in-memory Straatbeeld: what a person
 * sees for an address, with letters and additions, a postcode Straatbeeld has
 * no calendar for, across the turn of the year, and how the collector's
 * put-out rules and the stream table shape the answer.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PickupType, PlainDate, Testing as CoreTesting } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { collectors, Registry, Straatbeeld, Testing, toCollector, toSchedules } from "../src/index.ts"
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
        id: id("0000ZZ:1::"),
        street: "Teststraat",
        houseNumber: "1",
        houseLetter: null,
        addition: null,
        postCode: "0000ZZ",
        city: "Testdorp"
      })
    }).pipe(Effect.provide(Straatbeeld.layerTest())))

  it.effect("answers a unit the register lists with its postcode's calendar, under its own id", () =>
    Effect.gen(function*() {
      const c = yield* collector
      const [lettered] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "a" }))
      assert.deepStrictEqual([lettered.id, lettered.houseLetter, lettered.addition, lettered.street], [id("0000ZZ:2:A:"), "A", null, "Teststraat"])
      const [both] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 4, houseLetter: "A", addition: "2" }))
      assert.deepStrictEqual([both.id, both.houseLetter, both.addition], [id("0000ZZ:4:A:2"), "A", "2"])
      const [bare] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 4 }))
      assert.strictEqual(bare.id, id("0000ZZ:4::"))
      const days = (addressId: Address.AddressId) => c.schedules({ addressId, ...range("2026-12-01", "2027-12-31") })
      assert.deepStrictEqual(flat(yield* days(both.id)), flat(yield* days(bare.id)))
    }).pipe(Effect.provide(Straatbeeld.layerTest())))

  it.effect("never drops or adds a letter or addition: a unit the register does not list exactly is not found", () =>
    Effect.gen(function*() {
      const c = yield* collector
      // Only 2, 2A, 4 and 4A-2 exist: 2B, 4-2, 4A and 1-2 are not in the register.
      for (const input of [{ houseNumber: 2, houseLetter: "B" }, { houseNumber: 4, addition: "2" }, { houseNumber: 4, houseLetter: "A" }, { houseNumber: 1, addition: "2" }]) {
        const error = yield* Effect.flip(c.findAddresses(yield* query({ postCode: "0000ZZ", ...input })))
        assert.strictEqual(error._tag, "AddressNotFound", JSON.stringify(input))
      }
    }).pipe(Effect.provide(Straatbeeld.layerTest())))

  it.effect("asks Straatbeeld nothing for an address or unit the register does not list exactly", () =>
    Effect.gen(function*() {
      const { layer, seen } = yield* scripted([{ json: { collections: [] } }])
      const outcomes = yield* Effect.forEach(
        [{ houseNumber: 9 }, { houseNumber: 1, houseLetter: "B" }, { houseNumber: 4, addition: "2" }, { houseNumber: 4, houseLetter: "A" }],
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

describe("units Straatbeeld gives other days than their bare number", () => {
  // As on 24 December 2026: the bare number has one calendar, its letter (and anything Straatbeeld does not
  // recognise) gets the postcode's other one. Kliko cannot tell which is the unit's, so it shows neither.
  const bareDays = Testing.defaultEntries
  const otherDays: ReadonlyArray<Testing.FakeEntry> = [...Testing.defaultEntries, { name: "gft", date: "2027-01-06" }]
  const told: Testing.FakeStraatbeeld = { ...Testing.defaultStraatbeeld, schedules: { "0000ZZ": otherDays }, own: { "0000ZZ 2": bareDays } }
  const all = range("2026-12-01", "2027-12-31")
  const failureOf = <A, E extends { readonly _tag: string }>(effect: Effect.Effect<A, E>) =>
    Effect.map(Effect.flip(effect), (e) => ("reason" in e ? `${e._tag}: ${String(e.reason)}, ${"transient" in e && e.transient ? "transient" : "lasting"}` : e._tag))

  it.effect("the unit is unavailable (unitUnclear, lasting), never not found and never one of the two calendars", () =>
    Effect.gen(function*() {
      const c = yield* collector
      assert.strictEqual(yield* failureOf(c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "A" }))), "CollectorUnavailable: unitUnclear, lasting")
      assert.strictEqual(yield* failureOf(c.schedules({ addressId: id("0000ZZ:2:A:"), ...all })), "CollectorUnavailable: unitUnclear, lasting")
    }).pipe(Effect.provide(Straatbeeld.layerTest(told))))

  it.effect("its bare number keeps its own days, never the unit's, though the unit was asked just before", () =>
    Effect.gen(function*() {
      const c = yield* collector
      yield* Effect.flip(c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "A" })))
      const [bare] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 2 }))
      const shown = Arr.flatMap(yield* c.schedules({ addressId: bare.id, ...all }), (s) => s.dates)
      assert.notInclude(Arr.map(shown, String), "2027-01-06")
      assert.strictEqual(shown.length, Arr.dedupe(Arr.map(bareDays, (e) => `${e.date}|${e.name}`)).length)
    }).pipe(Effect.provide(Straatbeeld.layerTest(told))))

  it.effect("a unit's calendar never reads its bare number's kept answer in place of its own", () =>
    Effect.gen(function*() {
      const c = yield* collector
      yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 2 }))
      assert.strictEqual(yield* failureOf(c.schedules({ addressId: id("0000ZZ:2:A:"), ...all })), "CollectorUnavailable: unitUnclear, lasting")
    }).pipe(Effect.provide(Straatbeeld.layerTest(told))))

  it.effect("a calendar for one and none for the other is unavailable too, never not found", () =>
    Effect.gen(function*() {
      const unitIn = (fake: Testing.FakeStraatbeeld) =>
        Effect.gen(function*() {
          const c = yield* collector
          return yield* failureOf(c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "A" })))
        }).pipe(Effect.provide(Straatbeeld.layerTest(fake)))
      // The bare number has a calendar; the letter gets the 422 of a postcode with none.
      assert.strictEqual(yield* unitIn({ ...Testing.defaultStraatbeeld, schedules: {}, own: { "0000ZZ 2": bareDays } }), "CollectorUnavailable: unitUnclear, lasting")
      // And the other way round: the letter has a calendar, the bare number none.
      assert.strictEqual(yield* unitIn({ ...Testing.defaultStraatbeeld, schedules: {}, own: { "0000ZZ 2A": bareDays } }), "CollectorUnavailable: unitUnclear, lasting")
    }))

  it.effect("a unit Straatbeeld has no calendar for, asked either way, is not found", () =>
    Effect.gen(function*() {
      const none: Testing.FakeStraatbeeld = { ...Testing.defaultStraatbeeld, schedules: {} }
      const c = yield* Effect.provide(collector, Straatbeeld.layerTest(none))
      assert.strictEqual(yield* failureOf(c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "A" }))), "AddressNotFound")
    }))

  it.effect("the same days in another order are the same calendar", () =>
    Effect.gen(function*() {
      const reversed: Testing.FakeStraatbeeld = { ...Testing.defaultStraatbeeld, own: { "0000ZZ 2A": Arr.reverse(bareDays) } }
      const c = yield* Effect.provide(collector, Straatbeeld.layerTest(reversed))
      const [unit] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "A" }))
      assert.strictEqual(unit.id, id("0000ZZ:2:A:"))
    }))
})

describe("schedules", () => {
  it.effect("shows Straatbeeld's days per type, in Kliko's fixed order, with Drimmelen's put-out rule", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector).schedules({ addressId: id("0000ZZ:1::"), ...range("2026-12-01", "2027-12-31") })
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
      const got = yield* (yield* collector).schedules({ addressId: id("0000ZZ:3::"), ...range("2026-12-28", "2027-01-15") })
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
        register: { "0000ZZ": [{ houseNumber: "5", houseLetter: "", addition: "", street: "Teststraat", city: "Testdorp", municipality: CoreTesting.testMunicipality.code }] }
      }
      const c = yield* Effect.provide(collector, Straatbeeld.layerTest(fake))
      const got = yield* c.schedules({ addressId: id("0000ZZ:5::"), ...range("2028-02-01", "2028-03-31") })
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
      const got = yield* (yield* collector).schedules({ addressId: id("0000ZZ:1::"), ...range("2028-01-01", "2028-12-31") })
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
  it.effect("one per registry entry; Drimmelen is only listed as left out", () =>
    Effect.gen(function*() {
      const all = yield* collectors
      assert.deepStrictEqual(Arr.map(all, (c) => c.id), ["drimmelen"])
      const [c] = all
      assert.deepStrictEqual(c.coverage.served, [])
      assert.deepStrictEqual(Arr.map(c.coverage.excluded, (e) => e.municipality.code), ["1719"])
      assert.match(c.attribution ?? "", /Straatbeeld/)
    }).pipe(Effect.provide(Straatbeeld.layerTest())))
})
