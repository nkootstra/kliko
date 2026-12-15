/**
 * Gemeente Groningen's code table as a person sees it for a home: no code is
 * mapped until a source names it, so the two codes seen so far (`KCA`,
 * `KERSTBOMEN`) are "check with your collector" with no put-out time, and an
 * address with no pickup at all is unavailable until the live test proves
 * what it means.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Municipality, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Order from "effect/Order"
import { Burgerportaal, Registry, Testing, toCollector } from "../src/index.ts"

const GRONINGEN = "452048812597326549"

const entry = (overrides: Partial<Registry.Entry> = {}): Registry.Entry => {
  const found = Registry.entries.find((e) => e.id === "gemeente-groningen")
  assert.isDefined(found)
  return { ...(found ?? Registry.entries[0]), served: [Municipality.make("0014", "Groningen")], ...overrides }
}

const home = (houseNumber: number, pickups: ReadonlyArray<Testing.FakePickup>): Testing.FakeUnit => ({
  postCode: "0051AA",
  houseNumber,
  addition: "",
  municipalityId: "0014",
  pickups
})

const on = (date: string) => (fraction: string): Testing.FakePickup => ({ date, fraction })

const fake: Testing.FakeBurgerportaal = {
  [GRONINGEN]: [
    home(1, Arr.map(["KCA", "KERSTBOMEN"], on("2027-01-12"))),
    home(2, [])
  ]
}

const id = (value: string) => Address.AddressId.make(value)
const year = { from: PlainDate.PlainDate.make("2027-01-01"), to: PlainDate.PlainDate.make("2027-12-31") }
const collector = (e: Registry.Entry = entry()) => Effect.map(Effect.service(Burgerportaal), (api) => toCollector(e, api))

describe("Gemeente Groningen", () => {
  it.effect("shows the chemical-waste and Christmas-tree days as 'check with your collector', never a bin to put out", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector()).schedules({ addressId: id("0051AA:1::"), ...year })
      assert.deepStrictEqual(Arr.sort(Arr.map(got, (s) => PickupType.key(s.type)), Order.String), ["KCA", "KERSTBOMEN"])
      for (const s of got) {
        assert.isTrue(PickupType.isUnverified(s.type))
        assert.isFalse(PickupType.isKerbside(s.type))
        assert.isUndefined(s.putOut)
      }
    }).pipe(Effect.provide(Burgerportaal.layerTest(fake))))

  it.effect("an address with no pickup at all is unavailable, never 'no pickups', until the live test proves it", () =>
    Effect.gen(function*() {
      assert.strictEqual(entry().emptyCalendar, "Unproven")
      const exit = yield* Effect.exit((yield* collector()).schedules({ addressId: id("0051AA:2::"), ...year }))
      assert.isTrue(Exit.isFailure(exit))
    }).pipe(Effect.provide(Burgerportaal.layerTest(fake))))
})
