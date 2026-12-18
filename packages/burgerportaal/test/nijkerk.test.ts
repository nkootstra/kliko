/**
 * Gemeente Nijkerk, left out until an admission passes, and its code table and put-out rule as a person would see them: residual waste, GFT and PMD as
 * Nijkerk's Afvalstoffenbesluit names them, Christmas trees as its printed calendar does, chemical waste as the
 * truck it is handed to, no put-out time (bags and shared GFT enclosures leave no one rule for every address), and an
 * address with no pickup at all unavailable until the live test proves it.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Municipality, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import { Burgerportaal, Registry, Testing, toCollector } from "../src/index.ts"

const NIJKERK = "138204213565304094"

const entry = (): Registry.Entry => {
  const found = Registry.entries.find((e) => e.id === "gemeente-nijkerk")
  assert.isDefined(found)
  return found ?? Registry.entries[0]
}

const home = (houseNumber: number, pickups: ReadonlyArray<Testing.FakePickup>): Testing.FakeUnit => ({
  postCode: "0050AA",
  houseNumber,
  addition: "",
  municipalityId: "0267",
  pickups
})

const on = (date: string) => (fraction: string): Testing.FakePickup => ({ date, fraction })

const fake: Testing.FakeBurgerportaal = {
  [NIJKERK]: [home(1, Arr.map(["REST", "GFT", "PMD", "KST", "KCA"], on("2027-01-12"))), home(2, [])]
}

const id = (value: string) => Address.AddressId.make(value)
const year = { from: PlainDate.PlainDate.make("2027-01-01"), to: PlainDate.PlainDate.make("2027-12-31") }
// As it would be once admitted: the code table and put-out rules a home in Nijkerk would see.
const collector = Effect.map(
  Effect.service(Burgerportaal),
  (api) => toCollector({ ...entry(), served: [Municipality.make("0267", "Nijkerk")], excluded: [] }, api)
)

describe("Gemeente Nijkerk", () => {
  it("leaves Nijkerk out with its admission run's counts, under the organisation id the two Home Assistant integrations publish", () => {
    const found = entry()
    assert.strictEqual(found.organisationId, NIJKERK)
    assert.deepStrictEqual(found.served, [])
    assert.deepStrictEqual(found.starts, [])
    assert.deepStrictEqual(Arr.map(found.excluded, (x) => x.municipality), [Municipality.make("0267", "Nijkerk")])
    assert.include(found.excluded[0]?.reason ?? "", "19 of 48 compared homes lack the printed calendar's GFT day in week 35")
    assert.strictEqual(found.emptyCalendar, "Unproven")
  })

  it.effect("shows residual waste, GFT, PMD and Christmas trees at the door, and chemical waste as the truck", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector).schedules({ addressId: id("0050AA:1::"), ...year })
      assert.deepStrictEqual(
        Arr.map(got, (s) => [PickupType.key(s.type), PickupType.isKerbside(s.type)]),
        [["GREEN", true], ["GREY", true], ["MOBILE_DROP_OFF", false], ["PACKAGES", true], ["TREE", true]]
      )
      assert.isFalse(Arr.some(got, (s) => PickupType.isUnverified(s.type)))
    }).pipe(Effect.provide(Burgerportaal.layerTest(fake))))

  it.effect("gives no stream a put-out time: bags and shared GFT enclosures leave no one rule for every address", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(entry().putOut, { everywhere: {}, byMunicipality: {} })
      const got = yield* (yield* collector).schedules({ addressId: id("0050AA:1::"), ...year })
      assert.deepStrictEqual(Arr.filter(got, (s) => s.putOut !== undefined), [])
    }).pipe(Effect.provide(Burgerportaal.layerTest(fake))))

  it.effect("an address with no pickup at all is unavailable, never 'no pickups', until the live test proves it", () =>
    Effect.gen(function*() {
      const exit = yield* Effect.exit((yield* collector).schedules({ addressId: id("0050AA:2::"), ...year }))
      assert.isTrue(Exit.isFailure(exit))
    }).pipe(Effect.provide(Burgerportaal.layerTest(fake))))
})
