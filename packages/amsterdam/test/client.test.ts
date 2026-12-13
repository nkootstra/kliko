/**
 * The SDK and its collector over the in-memory table: what a person sees for
 * a home with bins, with morning bags, with only containers, with a schedule
 * Kliko can't date, and across the 53-week turn of the year.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PickupType, type PickupSchedule, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as TestClock from "effect/testing/TestClock"
import { Amsterdam, collectors, Registry, Rule, toCollector } from "../src/index.ts"

const query = (input: Address.AddressInput) => Effect.orDie(Address.toQuery(input))
const collector = Effect.map(Effect.service(Amsterdam), (api) => toCollector(Registry.registry, api))
const range = (from: string, to: string) => ({ from: PlainDate.PlainDate.make(from), to: PlainDate.PlainDate.make(to) })
const flat = (schedules: ReadonlyArray<PickupSchedule>) =>
  Arr.map(schedules, (s) => ({ type: PickupType.key(s.type), dates: Arr.map(s.dates, String), from: s.putOut?.from ?? null }))
/** 13 December 2026, 10:00 in Amsterdam. */
const DEC_13 = Date.UTC(2026, 11, 13, 9)

const find = (input: Address.AddressInput) =>
  Effect.gen(function*() {
    return yield* (yield* collector).findAddresses(yield* query(input))
  })

describe("findAddresses", () => {
  it.effect("finds a home with its street and town", () =>
    Effect.gen(function*() {
      const [home] = yield* find({ postCode: "0000 zz", houseNumber: 1 })
      assert.deepStrictEqual(home, {
        id: Address.AddressId.make("0000ZZ:1::"),
        street: "Teststraat",
        houseNumber: "1",
        houseLetter: null,
        addition: null,
        postCode: "0000ZZ",
        city: "Testdorp"
      })
    }).pipe(Effect.provide(Amsterdam.layerTest())))

  it.effect("a bare number with several homes lists them all, so the Calendar asks which", () =>
    Effect.gen(function*() {
      const homes = yield* find({ postCode: "0000ZZ", houseNumber: 2 })
      assert.deepStrictEqual(Arr.map(homes, (h) => [h.houseLetter, h.addition]), [["A", null], [null, "H"]])
    }).pipe(Effect.provide(Amsterdam.layerTest())))

  it.effect("picks exactly the letter or addition typed, and never drops it", () =>
    Effect.gen(function*() {
      const [lettered] = yield* find({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "a" })
      assert.strictEqual(lettered.id, "0000ZZ:2:A:")
      const [ground] = yield* find({ postCode: "0000ZZ", houseNumber: 2, addition: "h" })
      assert.strictEqual(ground.id, "0000ZZ:2::H")
      for (const input of [{ houseNumber: 2, houseLetter: "B" }, { houseNumber: 1, addition: "2" }, { houseNumber: 2, houseLetter: "A", addition: "1" }]) {
        const error = yield* Effect.flip(find({ postCode: "0000ZZ", ...input }))
        assert.strictEqual(error._tag, "AddressNotFound", JSON.stringify(input))
      }
    }).pipe(Effect.provide(Amsterdam.layerTest())))

  it.effect("a ground-floor H typed as a letter finds the home whose addition it is, as typed", () =>
    Effect.gen(function*() {
      const [ground] = yield* find({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "H" })
      assert.strictEqual(ground.id, "0000ZZ:2::H")
      assert.deepStrictEqual([ground.houseLetter, ground.addition], ["H", null])
    }).pipe(Effect.provide(Amsterdam.layerTest())))

  it.effect("an unknown address and a shop (not residential) are not found", () =>
    Effect.gen(function*() {
      for (const input of [{ postCode: "0000ZZ", houseNumber: 99 }, { postCode: "0000ZZ", houseNumber: 4 }]) {
        const error = yield* Effect.flip(find(input))
        assert.strictEqual(error._tag, "AddressNotFound")
      }
    }).pipe(Effect.provide(Amsterdam.layerTest())))
})

describe("schedules", () => {
  const schedulesOf = (id: string, from: string, to: string) =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_13)
      return flat(yield* (yield* collector).schedules({ addressId: Address.AddressId.make(id), ...range(from, to) }))
    })

  it.effect("bins: weekly, odd weeks, the 2nd Monday and bulky waste, until the even/odd weeks stop being known", () =>
    Effect.gen(function*() {
      const got = yield* schedulesOf("0000ZZ:1::", "2026-12-13", "2027-02-28")
      assert.deepStrictEqual(got, [
        { type: "GREEN", dates: ["2026-12-17", "2026-12-31"], from: "EveningBefore" },
        { type: "GREY", dates: ["2026-12-16", "2026-12-23", "2026-12-30"], from: "EveningBefore" },
        { type: "PAPER", dates: ["2026-12-14"], from: "EveningBefore" },
        // Bulky waste skips Christmas and New Year's Day, and stops with the calendar on 3 January.
        { type: "grof afval", dates: ["2026-12-18"], from: "EveningBefore" }
      ])
    }).pipe(Effect.provide(Amsterdam.layerTest())))

  it.effect("after the last known even/odd week, only the even/odd bin is left out; the others still show", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(Date.UTC(2027, 0, 5, 9)) // Tuesday 5 January 2027, no turn recorded
      const got = flat(yield* (yield* collector).schedules({ addressId: Address.AddressId.make("0000ZZ:1::"), ...range("2027-01-05", "2027-01-31") }))
      assert.deepStrictEqual(got.map((s) => s.type), ["GREY", "PAPER", "grof afval"])
      assert.deepStrictEqual(got.find((s) => s.type === "GREY")?.dates, ["2027-01-06", "2027-01-13", "2027-01-20", "2027-01-27"])
    }).pipe(Effect.provide(Amsterdam.layerTest())))

  it.effect("bags: out on the day itself, never the evening before", () =>
    Effect.gen(function*() {
      const got = yield* schedulesOf("0000ZZ:2:A:", "2026-12-14", "2026-12-20")
      assert.deepStrictEqual(got, [
        { type: "GREY", dates: ["2026-12-15", "2026-12-18"], from: "SameDay" },
        { type: "grof afval", dates: ["2026-12-18"], from: "EveningBefore" }
      ])
    }).pipe(Effect.provide(Amsterdam.layerTest())))

  it.effect("a home with only containers has no pickups at the door", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* schedulesOf("0000ZZ:3::", "2026-12-13", "2027-12-31"), [])
    }).pipe(Effect.provide(Amsterdam.layerTest())))

  it.effect("a schedule Kliko can't date is left out; the dated one stays", () =>
    Effect.gen(function*() {
      const got = yield* schedulesOf("0000ZZ:5::", "2026-12-13", "2027-01-31")
      assert.deepStrictEqual(got, [{ type: "PAPER", dates: ["2026-12-25", "2027-01-22"], from: "EveningBefore" }])
      const readings = yield* (yield* Amsterdam).readings("0000ZZ:5::")
      assert.deepStrictEqual(
        [Arr.filter(readings, Rule.Reading.$is("Dated")).length, Arr.filter(readings, Rule.Reading.$is("Unresolved")).length],
        [1, 1]
      )
    }).pipe(Effect.provide(Amsterdam.layerTest())))

  it.effect("an address Amsterdam no longer lists is unavailable, never 'no pickups'", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_13)
      const exit = yield* Effect.exit((yield* collector).schedules({ addressId: Address.AddressId.make("0000ZZ:9::"), ...range("2026-12-13", "2027-01-31") }))
      assert.isTrue(Exit.isFailure(exit))
      assert.include(JSON.stringify(exit), "unreadable response")
    }).pipe(Effect.provide(Amsterdam.layerTest())))

  it.effect("refuses ids it did not make and ranges that end before they start", () =>
    Effect.gen(function*() {
      const api = yield* Amsterdam
      for (const bad of ["0000ZZ:1:", "0000ZZ:1::&huisnummer=2", "0000ZZ:0::", "bag:0363200000000001"]) {
        const exit = yield* Effect.exit(api.schedules({ addressId: Address.AddressId.make(bad), ...range("2027-01-01", "2027-01-31") }))
        assert.isTrue(Exit.isFailure(exit), bad)
      }
      const backwards = yield* Effect.exit(api.schedules({ addressId: Address.AddressId.make("0000ZZ:1::"), ...range("2027-02-01", "2027-01-01") }))
      assert.isTrue(Exit.isFailure(backwards))
    }).pipe(Effect.provide(Amsterdam.layerTest())))
})

describe("collectors", () => {
  it.effect("are one collector serving Amsterdam", () =>
    Effect.gen(function*() {
      const list = yield* collectors
      assert.deepStrictEqual(Arr.map(list, (c) => [c.id, c.name, Arr.map(c.coverage.served, (m) => ({ code: String(m.code), name: m.name }))]), [
        ["amsterdam", "Gemeente Amsterdam", [{ code: "0363", name: "Amsterdam" }]]
      ])
    }).pipe(Effect.provide(Amsterdam.layerTest())))
})
