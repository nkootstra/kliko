/**
 * BAR-Afvalbeheer's code table, as a person sees it for a home in Barendrecht,
 * Albrandswaard or Ridderkerk: GFT and paper as bins, residual waste and PMD as
 * one bin, the mobile drop-off station and every other code "check with your
 * collector", each member's own put-out rule on its three minicontainers
 * (Barendrecht and Albrandswaard from 20.00, Ridderkerk from 22.00), and an
 * address with no pickup at all unavailable until the live test proves it.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Municipality, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Order from "effect/Order"
import { Burgerportaal, Registry, Testing, toCollector } from "../src/index.ts"

const BAR = "138204213564933497"

const entry = (): Registry.Entry => {
  const found = Registry.entries.find((e) => e.id === "bar-afvalbeheer")
  assert.isDefined(found)
  return found ?? Registry.entries[0]
}

const home = (houseNumber: number, municipalityId: string, pickups: ReadonlyArray<Testing.FakePickup>): Testing.FakeUnit => ({
  postCode: "0050AA",
  houseNumber,
  addition: "",
  municipalityId,
  pickups
})

const on = (date: string) => (fraction: string): Testing.FakePickup => ({ date, fraction })

const fake: Testing.FakeBurgerportaal = {
  [BAR]: [
    home(1, "0597", Arr.map(["PMDREST", "GFT", "OPK", "MAAS", "KERSTBOOM"], on("2027-01-12"))),
    home(2, "0489", []),
    home(3, "0489", Arr.map(["PMDREST", "GFT", "OPK", "MAAS"], on("2027-01-12"))),
    home(4, "0613", Arr.map(["PMDREST", "GFT", "OPK", "MAAS"], on("2027-01-12")))
  ]
}

const id = (value: string) => Address.AddressId.make(value)
const year = { from: PlainDate.PlainDate.make("2027-01-01"), to: PlainDate.PlainDate.make("2027-12-31") }
const collector = () => Effect.map(Effect.service(Burgerportaal), (api) => toCollector(entry(), api))

describe("BAR-Afvalbeheer", () => {
  it("serves Barendrecht, Albrandswaard and Ridderkerk, from their admission runs, with no empty calendar called 'no pickups'", () => {
    assert.deepStrictEqual(entry().served, [
      Municipality.make("0489", "Barendrecht"),
      Municipality.make("0613", "Albrandswaard"),
      Municipality.make("0597", "Ridderkerk")
    ])
    assert.deepStrictEqual(entry().excluded, [])
    assert.deepStrictEqual(entry().starts, [])
    assert.strictEqual(entry().emptyCalendar, "Unproven")
    assert.deepStrictEqual(entry().putOut.everywhere, {}, "the members' rules differ: none is the organisation's")
  })

  it.effect.each([
    { where: "Ridderkerk", unit: "0050AA:1::", hour: "22.00", earliest: "22:00" },
    { where: "Barendrecht", unit: "0050AA:3::", hour: "20.00", earliest: "20:00" },
    { where: "Albrandswaard", unit: "0050AA:4::", hour: "20.00", earliest: "20:00" }
  ])("shows GFT and paper as bins, residual waste with PMD as one, with $where's own rule: from $hour, quoted", ({ unit, hour, earliest }) =>
    Effect.gen(function*() {
      const got = yield* (yield* collector()).schedules({ addressId: id(unit), ...year })
      const known = Arr.filter(got, (s) => !PickupType.isUnverified(s.type))
      assert.deepStrictEqual(Arr.map(known, (s) => PickupType.key(s.type)), ["GREEN", "GREY_PACKAGES", "PAPER"])
      for (const s of known) {
        assert.isTrue(PickupType.isKerbside(s.type))
        // Art. 8 b and a, word for word: an edited quote fails.
        assert.deepStrictEqual(s.putOut, {
          from: "EveningBefore",
          instruction: "Art. 8 b: \"minicontainers mogen, mits goed gesloten, de avond voor de vastgestelde inzameldag vanaf " +
            `${hour} uur op de juiste wijze worden aangeboden". Art. 8 a: "minicontainers moeten op de vastgestelde ` +
            "inzameldag voor 7.30 uur worden aangeboden\".",
          earliest
        })
      }
      // The mobile drop-off station is no minicontainer: never a put-out rule.
      const station = got.find((s) => PickupType.key(s.type) === "Mobiel afvalaanbiedstation")
      assert.isDefined(station)
      assert.isUndefined(station?.putOut)
    }).pipe(Effect.provide(Burgerportaal.layerTest(fake))))

  it.effect("shows the mobile drop-off station, and every code no source names, as 'check with your collector'", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector()).schedules({ addressId: id("0050AA:1::"), ...year })
      const unknown = Arr.filter(got, (s) => PickupType.isUnverified(s.type))
      assert.deepStrictEqual(
        Arr.sort(Arr.map(unknown, (s) => PickupType.key(s.type)), Order.String),
        ["KERSTBOOM", "Mobiel afvalaanbiedstation"]
      )
      for (const s of unknown) {
        assert.isFalse(PickupType.isKerbside(s.type))
        assert.isUndefined(s.putOut)
      }
    }).pipe(Effect.provide(Burgerportaal.layerTest(fake))))

  it.effect("an address with no pickup at all is unavailable, never 'no pickups', until the live test proves it", () =>
    Effect.gen(function*() {
      const exit = yield* Effect.exit((yield* collector()).schedules({ addressId: id("0050AA:2::"), ...year }))
      assert.isTrue(Exit.isFailure(exit))
    }).pipe(Effect.provide(Burgerportaal.layerTest(fake))))
})
