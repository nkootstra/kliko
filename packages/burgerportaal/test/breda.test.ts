/**
 * Gemeente Breda's code table, as a person sees it for a home in Breda, Altena
 * or Moerdijk: residual waste, GFT, paper and packaging as bins, Christmas
 * trees and every other code "check with your collector", Altena's own put-out
 * rule on its bins and bags, Moerdijk's own on its bins and bags, none in Breda
 * (its city centre has its own times), and an address with no pickup at all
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
    home(2, "0758", []),
    home(3, "1959", Arr.map(["REST", "GFT+E", "OPK", "PBD", "KERSTBOMEN"], on("2027-01-12"))),
    home(4, "0758", Arr.map(["REST", "GFT+E", "OPK", "PBD"], on("2027-01-12")))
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
    assert.deepStrictEqual(entry().putOut.everywhere, {})
    assert.deepStrictEqual(Object.keys(entry().putOut.byMunicipality), ["1709", "1959"], "Moerdijk's and Altena's: never Breda's")
  })

  it.effect("shows residual waste, GFT, paper and packaging as bins, with Moerdijk's own rule, art. 6.1 word for word", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector()).schedules({ addressId: id("0080AA:1::"), ...year })
      const known = Arr.filter(got, (s) => !PickupType.isUnverified(s.type))
      assert.deepStrictEqual(Arr.map(known, (s) => PickupType.key(s.type)), ["GREEN", "GREY", "PACKAGES", "PAPER"])
      for (const s of known) {
        assert.isTrue(PickupType.isKerbside(s.type))
        // An edited quote fails.
        assert.deepStrictEqual(s.putOut, {
          from: "EveningBefore",
          instruction: "Art. 6.1 b: \"Op bij sub a van dit artikel bedoelde percelen mogen de daarvoor aangewezen " +
            "inzamelmiddelen niet worden aangeboden vóór 21.00 uur de avond voor de vastgestelde inzameldag\". " +
            "Art. 6.1 a: \"Inzamelmiddelen moeten worden aangeboden op de voor het betreffende perceel vastgestelde " +
            "inzameldag zoals aangegeven in de afvalwijzer uiterlijk om 07.00 uur.\"",
          earliest: "21:00"
        })
      }
    }).pipe(Effect.provide(Burgerportaal.layerTest(fake))))

  it.effect("shows no put-out time in Breda: its 21.00 does not hold in the city centre, which Kliko cannot tell apart", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector()).schedules({ addressId: id("0080AA:4::"), ...year })
      assert.deepStrictEqual(Arr.map(got, (s) => PickupType.key(s.type)), ["GREEN", "GREY", "PACKAGES", "PAPER"])
      assert.isTrue(Arr.every(got, (s) => s.putOut === undefined))
    }).pipe(Effect.provide(Burgerportaal.layerTest(fake))))

  it.effect("shows Altena's own rule on its bins and bags: from 20.00 the evening before, before 7.30, quoted", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector()).schedules({ addressId: id("0080AA:3::"), ...year })
      const bins = Arr.filter(got, (s) => !PickupType.isUnverified(s.type))
      assert.deepStrictEqual(Arr.map(bins, (s) => PickupType.key(s.type)), ["GREEN", "GREY", "PACKAGES", "PAPER"])
      for (const s of bins) {
        // Art. 6.1 b and a, word for word: an edited quote fails.
        assert.deepStrictEqual(s.putOut, {
          from: "EveningBefore",
          instruction: "Art. 6.1 b: \"inzamelmiddelen mogen, mits goed gesloten, de avond voor de vastgestelde inzameldag " +
            "vanaf 20.00 uur op de juiste wijze worden aangeboden\". Art. 6.1 a: \"inzamelmiddelen moeten worden " +
            "aangeboden op de voor het betreffende perceel vastgestelde inzameldag zoals aangegeven in de " +
            "afvalkalender/afval-app vóór 7.30 uur.\"",
          earliest: "20:00"
        })
      }
      const trees = Arr.filter(got, (s) => PickupType.isUnverified(s.type))
      assert.deepStrictEqual(Arr.map(trees, (s) => PickupType.key(s.type)), ["Kerstbomen"])
      assert.isUndefined(trees[0]?.putOut, "never on the trees")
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
