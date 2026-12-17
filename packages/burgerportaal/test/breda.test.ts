/**
 * Gemeente Breda's code table, as a person sees it for a home in Breda, Altena
 * or Moerdijk: residual waste, GFT, paper and packaging as bins, Christmas
 * trees and every other code "check with your collector", no put-out time (the
 * municipalities' rules differ), and an address with no pickup at all
 * unavailable until the live test proves it.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Municipality, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Order from "effect/Order"
import { Burgerportaal, Registry, Testing, toCollector } from "../src/index.ts"

const BREDA = "452048812597352613"

const entry = (): Registry.Entry => {
  const found = Registry.entries.find((e) => e.id === "gemeente-breda")
  assert.isDefined(found)
  return found ?? Registry.entries[0]
}

const home = (houseNumber: number, municipalityId: string, pickups: ReadonlyArray<Testing.FakePickup>): Testing.FakeUnit => ({
  postCode: "0080AA",
  houseNumber,
  addition: "",
  municipalityId,
  pickups
})

const on = (date: string) => (fraction: string): Testing.FakePickup => ({ date, fraction })

const fake: Testing.FakeBurgerportaal = {
  [BREDA]: [
    home(1, "1709", Arr.map(["REST", "GFT+E", "OPK", "PBD", "KERSTBOMEN", "LUIERS"], on("2027-01-12"))),
    home(2, "0758", [])
  ]
}

const id = (value: string) => Address.AddressId.make(value)
const year = { from: PlainDate.PlainDate.make("2027-01-01"), to: PlainDate.PlainDate.make("2027-12-31") }
const collector = () => Effect.map(Effect.service(Burgerportaal), (api) => toCollector(entry(), api))

describe("Gemeente Breda", () => {
  it("serves Breda, Altena and Moerdijk, from its admission run, with no empty calendar called 'no pickups'", () => {
    assert.deepStrictEqual(entry().served, [
      Municipality.make("0758", "Breda"),
      Municipality.make("1959", "Altena"),
      Municipality.make("1709", "Moerdijk")
    ])
    assert.deepStrictEqual(entry().starts, [])
    assert.strictEqual(entry().emptyCalendar, "Unproven")
    assert.deepStrictEqual(entry().putOut, { everywhere: {}, byMunicipality: {} })
  })

  it.effect("shows residual waste, GFT, paper and packaging as bins, with no put-out time", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector()).schedules({ addressId: id("0080AA:1::"), ...year })
      const known = Arr.filter(got, (s) => !PickupType.isUnverified(s.type))
      assert.deepStrictEqual(Arr.map(known, (s) => PickupType.key(s.type)), ["GREEN", "GREY", "PACKAGES", "PAPER"])
      for (const s of known) {
        assert.isTrue(PickupType.isKerbside(s.type))
        assert.isUndefined(s.putOut)
      }
    }).pipe(Effect.provide(Burgerportaal.layerTest(fake))))

  it.effect("shows Christmas trees, and every code no source names, as 'check with your collector'", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector()).schedules({ addressId: id("0080AA:1::"), ...year })
      const unknown = Arr.filter(got, (s) => PickupType.isUnverified(s.type))
      assert.deepStrictEqual(Arr.sort(Arr.map(unknown, (s) => PickupType.key(s.type)), Order.String), ["Kerstbomen", "LUIERS"])
      for (const s of unknown) {
        assert.isFalse(PickupType.isKerbside(s.type))
        assert.isUndefined(s.putOut)
      }
    }).pipe(Effect.provide(Burgerportaal.layerTest(fake))))

  it.effect("an address with no pickup at all is unavailable, never 'no pickups', until the live test proves it", () =>
    Effect.gen(function*() {
      const exit = yield* Effect.exit((yield* collector()).schedules({ addressId: id("0080AA:2::"), ...year }))
      assert.isTrue(Exit.isFailure(exit))
    }).pipe(Effect.provide(Burgerportaal.layerTest(fake))))
})
