/**
 * RMN's registry entry over the in-memory BurgerPortaal: its six member
 * municipalities, Houten from 1 January 2027 with PreZero named until then,
 * its code table (only the four bins RMN describes at the door, anything else
 * "check with your collector"), no put-out rule (RMN states none for its
 * bins), and an empty calendar never "no pickups".
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Calendar, Locator, Municipality, PickupType, PlainDate, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as DateTime from "effect/DateTime"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as TestClock from "effect/testing/TestClock"
import { Burgerportaal, collectorsOf, Registry, Testing, toCollector } from "../src/index.ts"

const RMN = Registry.entries.find((e) => e.id === "rmn")
const rmn = (): Registry.Entry => {
  if (RMN === undefined) throw new Error("no RMN entry")
  return RMN
}

const id = (value: string) => Address.AddressId.make(value)
const range = (from: string, to: string) => ({ from: PlainDate.PlainDate.make(from), to: PlainDate.PlainDate.make(to) })
const query = (input: Address.AddressInput) => Effect.orDie(Address.toQuery(input))
const collector = Effect.map(Effect.service(Burgerportaal), (api) => toCollector(rmn(), api))
const failure = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.map(Effect.exit(effect), (exit) => (Exit.isFailure(exit) ? JSON.stringify(exit.cause) : "succeeded"))

/** Homes at RMN's organisation: Nieuwegein (0070ZZ), Houten (0071ZZ), a flat (0072ZZ 3), and one BurgerPortaal places in Utrecht. */
const pickups = [
  ...Arr.map(Testing.every("2026-12-07", 14, "2027-12-31"), (date) => ({ date, fraction: "REST" })),
  ...Arr.map(Testing.every("2026-12-14", 14, "2027-12-31"), (date) => ({ date, fraction: "GFT" })),
  ...Arr.map(Testing.every("2026-12-10", 28, "2027-12-31"), (date) => ({ date, fraction: "PAPIER" })),
  ...Arr.map(Testing.every("2026-12-17", 28, "2027-12-31"), (date) => ({ date, fraction: "PMD" })),
  { date: "2027-03-17", fraction: "Grof Groen" }
]
const fake: Testing.FakeBurgerportaal = {
  [rmn().organisationId]: [
    { postCode: "0070ZZ", houseNumber: 1, addition: "", municipalityId: "0356", pickups },
    { postCode: "0071ZZ", houseNumber: 1, addition: "", municipalityId: "0321", pickups: Arr.filter(pickups, (p) => p.date >= "2027-01-01") },
    { postCode: "0072ZZ", houseNumber: 3, addition: "", municipalityId: "0356", pickups: [] },
    { postCode: "0073ZZ", houseNumber: 1, addition: "", municipalityId: "0344", pickups }
  ]
}
const layer = Burgerportaal.layerTest(fake)

describe("RMN's registry entry", () => {
  it("serves its six member municipalities, and Houten from 1 January 2027 with PreZero named until then", () => {
    const entry = rmn()
    assert.deepStrictEqual(Arr.map(entry.served, (m) => `${m.code} ${m.name}`), [
      "0308 Baarn",
      "0312 Bunnik",
      "0353 IJsselstein",
      "0356 Nieuwegein",
      "0342 Soest",
      "0355 Zeist",
      "0321 Houten"
    ])
    assert.deepStrictEqual(Arr.map(entry.starts, (s) => ({ ...s })), [{
      municipality: Municipality.make("0321", "Houten"),
      firstDay: PlainDate.PlainDate.make("2027-01-01"),
      previous: { collector: "PreZero", website: "https://www.houten.nl/afval/afvalkalender" }
    }])
    assert.deepStrictEqual(entry.excluded, [])
  })

  it("maps only the bins RMN describes, states no put-out time, and never calls an empty calendar 'no pickups'", () => {
    const entry = rmn()
    assert.deepStrictEqual(entry.codes, {
      REST: "GREY",
      GFT: "GREEN",
      PAPIER: "PAPER",
      PMD: "PACKAGES",
      "Grof Groen": { unverified: "Kerstboom" }
    })
    assert.deepStrictEqual(entry.putOut, { everywhere: {}, byMunicipality: {} })
    assert.strictEqual(entry.emptyCalendar, "Unproven")
  })
})

describe("RMN's collector", () => {
  it.effect("shows a Nieuwegein home's bins by RMN's codes, and anything else as 'check with your collector'", () =>
    Effect.gen(function*() {
      const c = yield* collector
      const [home] = yield* c.findAddresses(yield* query({ postCode: "0070ZZ", houseNumber: 1 }))
      const got = yield* c.schedules({ addressId: home.id, ...range("2027-03-01", "2027-03-31") })
      assert.deepStrictEqual(Arr.sort(Arr.map(got, (s) => PickupType.key(s.type)), (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)), ["GREEN", "GREY", "Kerstboom", "PACKAGES", "PAPER"])
      // RMN's `Grof Groen` is shown under RMN's own label, "check with your collector": never a bin to put out.
      const other = got.find((s) => PickupType.key(s.type) === "Kerstboom")?.type ?? PickupType.Grey
      assert.isTrue(PickupType.isUnverified(other))
      assert.isFalse(PickupType.isKerbside(other))
      assert.isTrue(Arr.every(got, (s) => s.putOut === undefined), "RMN states no put-out time")
    }).pipe(Effect.provide(layer)))

  it.effect("finds a Houten home: RMN answers for Houten from its first day", () =>
    Effect.gen(function*() {
      const c = yield* collector
      const [home] = yield* c.findAddresses(yield* query({ postCode: "0071ZZ", houseNumber: 1 }))
      assert.strictEqual(home.id, id("0071ZZ:1::"))
      const got = yield* c.schedules({ addressId: home.id, ...range("2027-01-01", "2027-01-31") })
      assert.isAbove(got.length, 0)
    }).pipe(Effect.provide(layer)))

  it.effect("a flat with no pickup at all is unavailable, never 'no pickups'", () =>
    Effect.gen(function*() {
      const result = yield* failure((yield* collector).schedules({ addressId: id("0072ZZ:3::"), ...range("2026-12-01", "2027-12-31") }))
      assert.include(result, "no days are listed for this address")
    }).pipe(Effect.provide(layer)))

  it.effect("an address BurgerPortaal places outside RMN's municipalities is unavailable, never answered as RMN's", () =>
    Effect.gen(function*() {
      const result = yield* failure((yield* collector).findAddresses(yield* query({ postCode: "0073ZZ", houseNumber: 1 })))
      assert.include(result, "a municipality this collector does not serve")
    }).pipe(Effect.provide(layer)))
})

describe("Houten through the Calendar, as RMN's entry answers it", () => {
  // BurgerPortaal already lists December days for this home; RMN starts on 1 January.
  const houten: Testing.FakeBurgerportaal = {
    [rmn().organisationId]: [{ postCode: "0071ZZ", houseNumber: 1, addition: "", municipalityId: "0321", pickups }]
  }
  const stack = Layer.unwrap(Effect.map(
    CoreTesting.makeLocator({ "0071ZZ": [Municipality.make("0321", "Houten")] }),
    (locator) =>
      Calendar.layer(collectorsOf([rmn()])).pipe(
        Layer.provide(ResponseCache.layerNone),
        Layer.provide(Layer.succeed(Locator.Locator, locator)),
        Layer.provide(Burgerportaal.layerTest(houten))
      )
  ))
  const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))
  const dates = Effect.gen(function*() {
    const calendar = yield* Calendar.Calendar
    const located = yield* calendar.resolve({ postCode: "0071ZZ", houseNumber: 1 })
    const listed = yield* calendar.pickups(located, range("2026-12-28", "2027-01-14"))
    return { collector: located.collector.name, dates: Arr.dedupe(Arr.map(listed, (p) => p.date)) }
  })

  it.effect("shows RMN's days from 1 January only, before midnight and after", () =>
    Effect.gen(function*() {
      // 23:59 on 31 December in Amsterdam, then a second after midnight.
      yield* at("2026-12-31T22:59:00Z")
      const before = yield* dates
      yield* at("2026-12-31T23:00:01Z")
      const after = yield* dates
      // BurgerPortaal's 28 December GFT day is never shown; RMN's January days are, the same on both sides of midnight.
      assert.deepStrictEqual(before.dates, ["2027-01-04", "2027-01-07", "2027-01-11", "2027-01-14"])
      assert.deepStrictEqual(after.dates, before.dates)
      assert.isTrue(Arr.some(houten[rmn().organisationId]?.[0]?.pickups ?? [], (p) => p.date === "2026-12-28"), "the fake lists a December day")
    }).pipe(Effect.provide(stack)))
})
