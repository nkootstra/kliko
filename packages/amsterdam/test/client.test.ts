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
import { Amsterdam, collectors, Registry, Rule, Testing, toCollector } from "../src/index.ts"
import { toSchedules } from "../src/operations/schedules.ts"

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

  describe("an address Amsterdam lists twice, under two BAG ids", () => {
    const twice = (rules?: ReadonlyArray<Testing.FakeRule>) => ({
      ...Testing.defaultTable,
      "0000ZZ:1::": { ...Testing.defaultTable["0000ZZ:1::"]!, alsoListedAs: { bagId: "0000000000000099", ...(rules === undefined ? {} : { rules }) } }
    })

    it.effect("is one address with one calendar when both listings say the same", () =>
      Effect.gen(function*() {
        yield* TestClock.setTime(Date.UTC(2026, 11, 13, 9))
        const homes = yield* find({ postCode: "0000ZZ", houseNumber: 1 })
        assert.deepStrictEqual(Arr.map(homes, (h) => h.id), ["0000ZZ:1::"])
        const got = flat(yield* (yield* collector).schedules({ addressId: homes[0].id, ...range("2026-12-14", "2026-12-20") }))
        // Each day once, as for an address listed once.
        assert.deepStrictEqual(Arr.map(got, (s) => `${s.type} ${s.dates.join(",")}`), ["GREEN 2026-12-17", "GREY 2026-12-16", "PAPER 2026-12-14", "grof afval 2026-12-18"])
      }).pipe(Effect.provide(Amsterdam.layerTest(twice()))))

    it.effect("listed first as a business with other rules, then as a home: the home and its own calendar", () =>
      Effect.gen(function*() {
        yield* TestClock.setTime(Date.UTC(2026, 11, 13, 9))
        const homes = yield* find({ postCode: "0000ZZ", houseNumber: 1 })
        assert.deepStrictEqual(Arr.map(homes, (h) => h.id), ["0000ZZ:1::"])
        const got = flat(yield* (yield* collector).schedules({ addressId: homes[0].id, ...range("2026-12-14", "2026-12-20") }))
        assert.deepStrictEqual(Arr.map(got, (s) => `${s.type} ${s.dates.join(",")}`), ["GREEN 2026-12-17", "GREY 2026-12-16", "PAPER 2026-12-14", "grof afval 2026-12-18"])
      }).pipe(Effect.provide(Amsterdam.layerTest({
        ...Testing.defaultTable,
        "0000ZZ:1::": {
          ...Testing.defaultTable["0000ZZ:1::"]!,
          residential: false,
          rules: [{ fraction: "Rest", route: "ZAKKENROOD", interval: "1", days: "maandag", how: "In rode afvalzak", putOut: "Tussen 17.00 en 18.00 uur" }],
          alsoListedAs: { bagId: "0000000000000099", rules: Testing.defaultTable["0000ZZ:1::"]!.rules, residential: true }
        }
      }))))

    it.effect("is one calendar when both listings hold the same rules in another order", () =>
      Effect.gen(function*() {
        yield* TestClock.setTime(Date.UTC(2026, 11, 13, 9))
        const got = flat(yield* (yield* collector).schedules({ addressId: Address.AddressId.make("0000ZZ:1::"), ...range("2026-12-14", "2026-12-20") }))
        assert.deepStrictEqual(Arr.map(got, (s) => `${s.type} ${s.dates.join(",")}`), ["GREEN 2026-12-17", "GREY 2026-12-16", "PAPER 2026-12-14", "grof afval 2026-12-18"])
      }).pipe(Effect.provide(Amsterdam.layerTest(twice(Arr.reverse(Testing.defaultTable["0000ZZ:1::"]!.rules))))))

    it.effect("is unavailable when the listings hold as many rules but one differs", () =>
      Effect.gen(function*() {
        yield* TestClock.setTime(Date.UTC(2026, 11, 13, 9))
        const error = yield* Effect.flip((yield* collector).schedules({ addressId: Address.AddressId.make("0000ZZ:1::"), ...range("2026-12-14", "2026-12-20") }))
        assert.strictEqual(error._tag, "CollectorUnavailable")
      }).pipe(Effect.provide(Amsterdam.layerTest(twice(Arr.map(Testing.defaultTable["0000ZZ:1::"]!.rules, (rule, i) =>
        i === 0 ? { ...rule, days: rule.days === "maandag" ? "dinsdag" : "maandag" } : rule))))))

    it.effect("is unavailable, never a guess, when two home listings disagree", () =>
      Effect.gen(function*() {
        yield* TestClock.setTime(Date.UTC(2026, 11, 13, 9))
        const error = yield* Effect.flip((yield* collector).schedules({ addressId: Address.AddressId.make("0000ZZ:1::"), ...range("2026-12-14", "2026-12-20") }))
        assert.strictEqual(error._tag, "CollectorUnavailable")
      }).pipe(Effect.provide(Amsterdam.layerTest(twice([{ fraction: "Rest", route: "ROLCONTAIN", interval: "1", days: "maandag", putOut: "Zondag vanaf 21.00 tot maandag 07.00 uur" }])))))
  })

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

  it.effect("a shop whose letter was typed is not found, even next to a home with that letter as its addition", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(find({ postCode: "0000ZZ", houseNumber: 7, houseLetter: "H" }))
      assert.strictEqual(error._tag, "AddressNotFound")
      // The home is found by its own spelling.
      const [ground] = yield* find({ postCode: "0000ZZ", houseNumber: 7, addition: "H" })
      assert.strictEqual(ground.id, "0000ZZ:7::H")
    }).pipe(Effect.provide(Amsterdam.layerTest({
      ...Testing.defaultTable,
      "0000ZZ:7:H:": { street: "Teststraat", city: "Testdorp", bagId: "0000000000000007", rules: Testing.bagRules, residential: false },
      "0000ZZ:7::H": { street: "Teststraat", city: "Testdorp", bagId: "0000000000000008", rules: Testing.containerRules }
    }))))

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

  it.effect("bins: weekly, odd weeks (numbering restarts after week 53), the 2nd Monday and bulky waste", () =>
    Effect.gen(function*() {
      const got = yield* schedulesOf("0000ZZ:1::", "2026-12-13", "2027-02-28")
      assert.deepStrictEqual(got, [
        // Week 53 of 2026 and week 1 of 2027 are both odd, as in Amsterdam's own app.
        { type: "GREEN", dates: ["2026-12-17", "2026-12-31", "2027-01-07", "2027-01-21", "2027-02-04", "2027-02-18"], from: "EveningBefore" },
        {
          type: "GREY",
          dates: ["2026-12-16", "2026-12-23", "2026-12-30", "2027-01-06", "2027-01-13", "2027-01-20", "2027-01-27", "2027-02-03", "2027-02-10", "2027-02-17", "2027-02-24"],
          from: "EveningBefore"
        },
        { type: "PAPER", dates: ["2026-12-14", "2027-01-11", "2027-02-08"], from: "EveningBefore" },
        // Bulky waste skips Christmas and New Year's Day.
        {
          type: "grof afval",
          dates: ["2026-12-18", "2027-01-08", "2027-01-15", "2027-01-22", "2027-01-29", "2027-02-05", "2027-02-12", "2027-02-19", "2027-02-26"],
          from: "EveningBefore"
        }
      ])
    }).pipe(Effect.provide(Amsterdam.layerTest())))

  it("past the last decided even/odd week, only the even/odd bin is left out; the others still show", () => {
    const putOut = { from: "EveningBefore" as const, instruction: "Woensdag vanaf 21.00 tot donderdag 07.00 uur" }
    const weekly = Rule.Reading.Dated({ fraction: "Rest", type: PickupType.Grey, recurrence: Rule.Recurrence.Weekly({ days: [3] }), putOut, skipsHolidays: false, skips: [] })
    const odd = Rule.Reading.Dated({ fraction: "GFT", type: PickupType.Green, recurrence: Rule.Recurrence.Parity({ days: [4], even: false }), putOut, skipsHolidays: false, skips: [] })
    // As if no reading were recorded for the weeks after 2026's week 53.
    const got = flat(toSchedules([weekly, odd], range("2027-01-05", "2027-01-31"), PlainDate.PlainDate.make("2027-01-05"), { from: 2026, turns: [] }))
    assert.deepStrictEqual(got, [{ type: "GREY", dates: ["2027-01-06", "2027-01-13", "2027-01-20", "2027-01-27"], from: "EveningBefore" }])
  })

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

  it.effect("a schedule Kliko can't date comes back undated, with its reason; the dated one stays", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_13)
      const all = yield* (yield* collector).schedules({ addressId: Address.AddressId.make("0000ZZ:5::"), ...range("2026-12-13", "2027-01-31") })
      assert.deepStrictEqual(flat(all), [
        { type: "GREY", dates: [], from: null },
        { type: "PAPER", dates: ["2026-12-25", "2027-01-22"], from: "EveningBefore" }
      ])
      // Weesp's 4-weekly residual waste: Amsterdam names no start week, so Kliko gives no days at all.
      assert.deepStrictEqual(Arr.map(all, (s) => s.unresolved ?? null), ["start_date_unknown", null])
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
      assert.include(JSON.stringify(exit), "\"reason\":\"addressGone\"", "the upstream forgot the address: not a format change")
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
