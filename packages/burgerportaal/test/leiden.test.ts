/**
 * Gemeente Leiden's code table, as a person sees it: residual waste that takes packaging too, GFT and paper as bins, Christmas trees as a
 * collection at the door, each with Leiden's own put-out rule (on the day itself), every other code "check with your
 * collector", and an address with no pickup at all unavailable.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Municipality, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import { Burgerportaal, Registry, Testing, toCollector } from "../src/index.ts"
import { isSeen, TREE_ONLY_SEEN } from "./treeOnly.ts"

const LEIDEN = "452048812597352136"

const entry = (): Registry.Entry => {
  const found = Registry.entries.find((e) => e.id === "gemeente-leiden")
  assert.isDefined(found)
  return found ?? Registry.entries[0]
}

const home = (houseNumber: number, codes: ReadonlyArray<string>): Testing.FakeUnit => ({
  postCode: "0000ZZ",
  houseNumber,
  addition: "",
  municipalityId: "0546",
  pickups: Arr.map(codes, (fraction) => ({ date: "2027-01-12", fraction }))
})

const fake: Testing.FakeBurgerportaal = {
  [LEIDEN]: [home(1, ["REST", "GFT", "PAPIER", "KERSTBOOM", "TEXTIEL"]), home(2, ["KERSTBOOM"]), home(3, [])]
}

const id = (value: string) => Address.AddressId.make(value)
const year = { from: PlainDate.PlainDate.make("2027-01-01"), to: PlainDate.PlainDate.make("2027-12-31") }
const collector = () => Effect.map(Effect.service(Burgerportaal), (api) => toCollector(entry(), api))

const BIN = { from: "SameDay", instruction: "Zet uw container op de ophaaldag in de ochtend vóór 7.00 uur buiten." } as const
const TREE = {
  from: "SameDay",
  instruction: "Zet uw kerstboom op de aangegeven ophaaldag in de ochtend vóór 7.30 uur buiten. Plaats de boom naast de " +
    "stalen plaat van de ondergrondse container voor restafval of op de aanbiedplek van de minicontainers."
} as const

describe("Gemeente Leiden", () => {
  it("serves Leiden alone, with no empty calendar called 'no pickups'", () => {
    assert.deepStrictEqual(entry().served, [Municipality.make("0546", "Leiden")])
    assert.strictEqual(entry().emptyCalendar, "Unproven")
  })

  it.effect("shows each stream under Leiden's own rule, on the day itself, and an unnamed code without one", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector()).schedules({ addressId: id("0000ZZ:1::"), ...year })
      const rules = Object.fromEntries(Arr.map(got, (s) => [PickupType.key(s.type), s.putOut]))
      assert.deepStrictEqual(rules, { GREEN: BIN, GREY_PACKAGES: BIN, PAPER: BIN, TREE, TEXTIEL: undefined })
      assert.deepStrictEqual(Arr.map(Arr.filter(got, (s) => PickupType.isUnverified(s.type)), (s) => PickupType.key(s.type)), ["TEXTIEL"])
    }).pipe(Effect.provide(Burgerportaal.layerTest(fake))))

  it.effect("shows a home that has only the Christmas tree day that day alone", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector()).schedules({ addressId: id("0000ZZ:2::"), ...year })
      assert.deepStrictEqual(Arr.map(got, (s) => [PickupType.key(s.type), s.dates]), [["TREE", [PlainDate.PlainDate.make("2027-01-12")]]])
    }).pipe(Effect.provide(Burgerportaal.layerTest(fake))))

  it.effect("an address with no pickup at all is unavailable, never 'no pickups'", () =>
    Effect.gen(function*() {
      const got = yield* Effect.exit((yield* collector()).schedules({ addressId: id("0000ZZ:3::"), ...year }))
      assert.isTrue(Exit.isFailure(got))
    }).pipe(Effect.provide(Burgerportaal.layerTest(fake))))
})

describe("Leiden's tree-only homes", () => {
  // Fails on purpose until the owner has seen the share from Leiden's admission run (`treeOnly.ts`): the branch stays
  // unmerged until then. Record the counts line and the day the owner saw it in TREE_ONLY_SEEN.
  it("the owner has seen Leiden's tree-only share from its admission run", () => {
    assert.isTrue(isSeen(TREE_ONLY_SEEN["gemeente-leiden"]?.["0546"]), "no tree-only share seen by the owner for Leiden yet")
  })

  it("counts only an entry with the day the owner saw it and the share as counts", () => {
    assert.isFalse(isSeen({ seen: "", share: "" }), "an empty entry is no share seen")
    assert.isFalse(isSeen({ seen: "2026-12-27", share: "" }))
    assert.isFalse(isSeen({ seen: "27 December", share: "3 of 30" }))
    assert.isFalse(isSeen({ seen: "2026-02-30", share: "3 of 30" }), "not a real day")
    assert.isFalse(isSeen({ seen: "2026-12-27", share: "31 of 30" }))
    assert.isFalse(isSeen({ seen: "2026-12-27", share: "0 of 0" }))
    assert.isFalse(isSeen(undefined))
    assert.isTrue(isSeen({ seen: "2026-12-27", share: "3 of 30" }))
    assert.isTrue(isSeen({ seen: "2026-12-27", share: "0 of 30" }))
  })
})
