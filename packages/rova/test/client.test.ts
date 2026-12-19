/**
 * The SDK and its collector over the in-memory ROVA: what a person sees for
 * an address, with letters and additions, across the turn of the year, and
 * when ROVA has not published a year.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import { collectors, Registry, Rova, Testing, toCollector } from "../src/index.ts"

const query = (input: Address.AddressInput) => Effect.orDie(Address.toQuery(input))
const id = (value: string) => Address.AddressId.make(value)
const range = (from: string, to: string) => ({ from: PlainDate.PlainDate.make(from), to: PlainDate.PlainDate.make(to) })
const collector = Effect.map(Effect.service(Rova), (api) => toCollector(Registry.registry, api))
const flat = (schedules: ReadonlyArray<{ readonly type: PickupType.PickupType; readonly dates: ReadonlyArray<string> }>) =>
  Arr.map(schedules, (s) => ({ type: PickupType.key(s.type), dates: [...s.dates] }))

describe("findAddresses", () => {
  it.effect("finds the address ROVA knows, as typed, with its street and town", () =>
    Effect.gen(function*() {
      const [address] = yield* (yield* collector).findAddresses(yield* query({ postCode: "0000 zz", houseNumber: 1 }))
      assert.deepStrictEqual(address, {
        id: id("0000ZZ:1:"),
        street: "Teststraat",
        houseNumber: "1",
        houseLetter: null,
        addition: null,
        postCode: "0000ZZ",
        city: "Testdorp"
      })
    }).pipe(Effect.provide(Rova.layerTest())))

  it.effect("asks for exactly the letter typed, and never drops it to find a calendar", () =>
    Effect.gen(function*() {
      const c = yield* collector
      const [lettered] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "a" }))
      assert.strictEqual(lettered.id, "0000ZZ:2:A")
      assert.strictEqual(lettered.houseLetter, "A")
      // Only 2A exists: the bare number and another letter are unknown.
      for (const input of [{ houseNumber: 2 }, { houseNumber: 2, houseLetter: "B" }, { houseNumber: 1, addition: "2" }]) {
        const error = yield* Effect.flip(c.findAddresses(yield* query({ postCode: "0000ZZ", ...input })))
        assert.strictEqual(error._tag, "AddressNotFound")
      }
    }).pipe(Effect.provide(Rova.layerTest())))
})

describe("schedules", () => {
  it.effect("merges the overlapping years ROVA returns, each pickup once, in a fixed order", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector).schedules({ addressId: id("0000ZZ:1:"), ...range("2026-12-01", "2027-12-31") })
      assert.deepStrictEqual(Arr.map(got, (s) => PickupType.key(s.type)), ["GREEN", "GREY", "MOBILE_DROP_OFF", "PACKAGES", "PAPER"])
      const green = got[0]?.dates ?? []
      assert.strictEqual(green.length, Testing.every("2026-12-14", 14, "2027-12-31").length)
      assert.deepStrictEqual(green, Arr.dedupe(green))
    }).pipe(Effect.provide(Rova.layerTest())))

  it.effect("crosses the turn of the year", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector).schedules({ addressId: id("0000ZZ:1:"), ...range("2026-12-26", "2027-01-12") })
      assert.deepStrictEqual(flat(got), [
        { type: "GREEN", dates: ["2026-12-28", "2027-01-11"] },
        { type: "MOBILE_DROP_OFF", dates: ["2027-01-09"] },
        { type: "PACKAGES", dates: ["2026-12-29", "2027-01-12"] }
      ])
    }).pipe(Effect.provide(Rova.layerTest())))

  it.effect("shows the GRIP-wagen as a mobile drop-off, never a bin", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector).schedules({ addressId: id("0000ZZ:1:"), ...range("2027-01-09", "2027-01-09") })
      assert.deepStrictEqual(flat(got), [{ type: "MOBILE_DROP_OFF", dates: ["2027-01-09"] }])
      assert.isFalse(PickupType.isKerbside(got[0]?.type ?? PickupType.Grey))
    }).pipe(Effect.provide(Rova.layerTest())))

  it.effect("keeps several streams on one day, an unmapped stream under ROVA's own name, and 29 February", () =>
    Effect.gen(function*() {
      const rova: Testing.FakeRova = {
        "0000ZZ:5:": {
          street: "Teststraat",
          city: "TESTDORP",
          rovaId: 21,
          entries: [
            { date: "2028-02-29", code: "GFT", title: "Gft" },
            { date: "2028-02-29", code: "PMD", title: "Pmd" },
            { date: "2028-02-29", code: "TEX", title: "Textiel" },
            { date: "2028-02-29", code: "GFT", title: "Gft" }
          ]
        }
      }
      const got = yield* Effect.flatMap(collector, (c) =>
        c.schedules({ addressId: id("0000ZZ:5:"), ...range("2028-01-01", "2028-12-31") })).pipe(
          Effect.provide(Rova.layerTest(rova))
        )
      assert.deepStrictEqual(flat(got), [
        { type: "GREEN", dates: ["2028-02-29"] },
        { type: "PACKAGES", dates: ["2028-02-29"] },
        { type: "Textiel", dates: ["2028-02-29"] }
      ])
    }))

  it.effect("a year ROVA has not published is simply empty, never extrapolated", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector).schedules({ addressId: id("0000ZZ:1:"), ...range("2028-01-01", "2028-12-31") })
      assert.deepStrictEqual(got, [])
    }).pipe(Effect.provide(Rova.layerTest())))

  it.effect("an address with no calendar (shared containers) has no pickups", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector).schedules({ addressId: id("0000ZZ:3:"), ...range("2026-12-01", "2027-12-31") })
      assert.deepStrictEqual(got, [])
    }).pipe(Effect.provide(Rova.layerTest())))

  it.effect("an address ROVA no longer knows is unavailable, never 'no pickups'", () =>
    Effect.gen(function*() {
      const exit = yield* Effect.exit((yield* collector).schedules({ addressId: id("0000ZZ:9:"), ...range("2026-12-01", "2027-12-31") }))
      assert.isTrue(Exit.isFailure(exit))
      assert.include(JSON.stringify(exit), "unreadable response")
      assert.include(JSON.stringify(exit), "\"reason\":\"addressGone\"", "the upstream forgot the address: not a format change")
    }).pipe(Effect.provide(Rova.layerTest())))

  it.effect("refuses ids it did not make and ranges that end before they start", () =>
    Effect.gen(function*() {
      const api = yield* Rova
      for (const bad of ["/nl/0000ZZ/1/", "0000ZZ:1:a", "0000ZZ:0:", "https://elsewhere.example/0000ZZ:1:"]) {
        const exit = yield* Effect.exit(api.schedules({ addressId: id(bad), ...range("2027-01-01", "2027-01-31") }))
        assert.isTrue(Exit.isFailure(exit), bad)
      }
      const backwards = yield* Effect.exit(api.schedules({ addressId: id("0000ZZ:1:"), ...range("2027-02-01", "2027-01-01") }))
      assert.isTrue(Exit.isFailure(backwards))
    }).pipe(Effect.provide(Rova.layerTest())))
})

describe("collectors", () => {
  it.effect("are one ROVA collector serving the registry's municipalities", () =>
    Effect.gen(function*() {
      const list = yield* collectors
      assert.deepStrictEqual(Arr.map(list, (c) => [c.id, c.name]), [["rova", "ROVA"]])
      assert.strictEqual(list[0].coverage.served.length, Registry.registry.served.length)
    }).pipe(Effect.provide(Rova.layerTest())))
})
