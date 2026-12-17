/**
 * Gemeente Assen's code table and put-out rule, as a person sees them for a
 * home: residual waste, GFT, paper and PMD as Assen's regulation names them, every other code
 * "check with your collector", put out from 20.00 the evening before, and an
 * address with no pickup at all unavailable until the live test proves it.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Municipality, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Order from "effect/Order"
import { Burgerportaal, Registry, Testing, toCollector } from "../src/index.ts"

const ASSEN = "138204213565303512"

const entry = (overrides: Partial<Registry.Entry> = {}): Registry.Entry => {
  const found = Registry.entries.find((e) => e.id === "gemeente-assen")
  assert.isDefined(found)
  return { ...(found ?? Registry.entries[0]), served: [Municipality.make("0106", "Assen")], ...overrides }
}

const home = (houseNumber: number, pickups: ReadonlyArray<Testing.FakePickup>): Testing.FakeUnit => ({
  postCode: "0050AA",
  houseNumber,
  addition: "",
  municipalityId: "0106",
  pickups
})

const on = (date: string) => (fraction: string): Testing.FakePickup => ({ date, fraction })

const fake: Testing.FakeBurgerportaal = {
  [ASSEN]: [
    home(1, Arr.map(["PAPIER", "PMD", "GFT", "REST", "LUIERS", "KCA", "KERSTBOMEN"], on("2027-01-12"))),
    home(2, [])
  ]
}

const id = (value: string) => Address.AddressId.make(value)
const year = { from: PlainDate.PlainDate.make("2027-01-01"), to: PlainDate.PlainDate.make("2027-12-31") }
const collector = (e: Registry.Entry = entry()) => Effect.map(Effect.service(Burgerportaal), (api) => toCollector(e, api))

describe("Gemeente Assen", () => {
  it("serves Assen alone, from its admission run, with no empty calendar called 'no pickups'", () => {
    const found = Registry.entries.find((e) => e.id === "gemeente-assen")
    assert.deepStrictEqual(found?.served, [Municipality.make("0106", "Assen")])
    assert.deepStrictEqual(found?.starts, [])
    assert.strictEqual(found?.emptyCalendar, "Unproven")
  })

  it.effect("shows residual waste, GFT, paper and PMD as bins, put out from 20.00 the evening before, in Assen's own words", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector()).schedules({ addressId: id("0050AA:1::"), ...year })
      const known = Arr.filter(got, (s) => !PickupType.isUnverified(s.type))
      assert.deepStrictEqual(Arr.map(known, (s) => PickupType.key(s.type)), ["GREEN", "GREY", "PACKAGES", "PAPER"])
      for (const s of known) {
        assert.isTrue(PickupType.isKerbside(s.type))
        assert.deepStrictEqual(s.putOut, {
          from: "EveningBefore",
          instruction:
            "Inzamelmiddelen mogen, mits goed gesloten, de avond voor de vastgestelde inzameldag vanaf 20.00 uur op de juiste wijze worden aangeboden.",
          earliest: "20:00"
        })
      }
    }).pipe(Effect.provide(Burgerportaal.layerTest(fake))))

  it.effect("leaves every code no source names as 'check with your collector', with no put-out time", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector()).schedules({ addressId: id("0050AA:1::"), ...year })
      const unknown = Arr.filter(got, (s) => PickupType.isUnverified(s.type))
      assert.deepStrictEqual(
        Arr.sort(Arr.map(unknown, (s) => PickupType.key(s.type)), Order.String),
        ["KCA", "KERSTBOMEN", "LUIERS"]
      )
      for (const s of unknown) {
        assert.isFalse(PickupType.isKerbside(s.type))
        assert.isUndefined(s.putOut)
      }
    }).pipe(Effect.provide(Burgerportaal.layerTest(fake))))

  it.effect("an address with no pickup at all is unavailable, never 'no pickups', until the live test proves it", () =>
    Effect.gen(function*() {
      assert.strictEqual(entry().emptyCalendar, "Unproven")
      const exit = yield* Effect.exit((yield* collector()).schedules({ addressId: id("0050AA:2::"), ...year }))
      assert.isTrue(Exit.isFailure(exit))
    }).pipe(Effect.provide(Burgerportaal.layerTest(fake))))
})
