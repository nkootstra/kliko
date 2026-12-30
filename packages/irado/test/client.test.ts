/**
 * The SDK and its collectors over the in-memory Irado: what a person sees for
 * an address, with letters and additions, across the turn of the year, up to
 * the last published day, and how each municipality's put-out rules and the
 * type rules shape the answer.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Option from "effect/Option"
import { collectors, Irado, Registry, type Testing, toCollector } from "../src/index.ts"

const query = (input: Address.AddressInput) => Effect.orDie(Address.toQuery(input))
const id = (value: string) => Address.AddressId.make(value)
const range = (from: string, to: string) => ({ from: PlainDate.PlainDate.make(from), to: PlainDate.PlainDate.make(to) })
const entry = (collectorId: string) => Option.getOrThrow(Arr.findFirst(Registry.entries, (e) => e.id === collectorId))
const collector = (collectorId = "irado-schiedam") => Effect.map(Effect.service(Irado), (api) => toCollector(entry(collectorId), api))
const flat = (schedules: ReadonlyArray<{ readonly type: PickupType.PickupType; readonly dates: ReadonlyArray<string> }>) =>
  Arr.map(schedules, (s) => ({ type: PickupType.key(s.type), dates: [...s.dates] }))

describe("findAddresses", () => {
  it.effect("finds the address Irado knows, as typed, without inventing a street or town", () =>
    Effect.gen(function*() {
      const [address] = yield* (yield* collector()).findAddresses(yield* query({ postCode: "0000 zz", houseNumber: 1 }))
      assert.deepStrictEqual(address, {
        id: id("0000ZZ:1:"),
        street: "",
        houseNumber: "1",
        houseLetter: null,
        addition: null,
        postCode: "0000ZZ",
        city: ""
      })
      assert.strictEqual(Address.format(address), "1, 0000ZZ")
    }).pipe(Effect.provide(Irado.layerTest())))

  it.effect("asks for exactly the letter and addition typed, and never drops them to find a calendar", () =>
    Effect.gen(function*() {
      const c = yield* collector()
      const [lettered] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "a" }))
      assert.strictEqual(lettered.id, "0000ZZ:2:A")
      const [both] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 4, houseLetter: "A", addition: "2" }))
      assert.deepStrictEqual([both.id, both.houseLetter, both.addition], ["0000ZZ:4:A-2", "A", "2"])
      // Only 2A and 4A-2 exist: the bare numbers, another letter, the letter alone and a made-up addition are unknown.
      for (const input of [{ houseNumber: 2 }, { houseNumber: 4 }, { houseNumber: 4, houseLetter: "A" }, { houseNumber: 2, houseLetter: "B" }, { houseNumber: 1, addition: "2" }]) {
        const error = yield* Effect.flip(c.findAddresses(yield* query({ postCode: "0000ZZ", ...input })))
        assert.strictEqual(error._tag, "AddressNotFound", JSON.stringify(input))
      }
    }).pipe(Effect.provide(Irado.layerTest())))
})

describe("schedules", () => {
  it.effect("shows Irado's days per type, in a fixed order", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector()).schedules({ addressId: id("0000ZZ:1:"), ...range("2026-12-01", "2027-12-31") })
      assert.deepStrictEqual(Arr.map(got, (s) => PickupType.key(s.type)), ["GREEN", "GREY", "PAPER"])
      assert.isTrue(Arr.every(got, (s) => PickupType.isKerbside(s.type)))
    }).pipe(Effect.provide(Irado.layerTest())))

  it.effect("crosses the turn of the year", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector()).schedules({ addressId: id("0000ZZ:1:"), ...range("2026-12-28", "2027-01-15") })
      assert.deepStrictEqual(flat(got), [
        { type: "GREEN", dates: ["2026-12-31", "2027-01-14"] },
        { type: "GREY", dates: ["2027-01-04"] },
        { type: "PAPER", dates: ["2027-01-13"] }
      ])
    }).pipe(Effect.provide(Irado.layerTest())))

  it.effect("keeps several streams on one day, each day once, an unmapped stream under its own name, and 29 February", () =>
    Effect.gen(function*() {
      const irado: Testing.FakeIrado = {
        "0000ZZ:5:": [
          { date: "2028-02-29", type: "gft" },
          { date: "2028-02-29", type: "papier" },
          { date: "2028-02-29", type: "kunststof" },
          { date: "2028-02-29", type: "gft" }
        ]
      }
      const got = yield* Effect.flatMap(collector(), (c) => c.schedules({ addressId: id("0000ZZ:5:"), ...range("2028-01-01", "2028-12-31") })).pipe(
        Effect.provide(Irado.layerTest(irado))
      )
      assert.deepStrictEqual(flat(got), [
        { type: "GREEN", dates: ["2028-02-29"] },
        { type: "PAPER", dates: ["2028-02-29"] },
        { type: "kunststof", dates: ["2028-02-29"] }
      ])
      // Unmapped: "check with your collector", never a bin to put out.
      assert.isFalse(PickupType.isKerbside(got[2]?.type ?? PickupType.Grey))
      assert.isTrue(PickupType.isUnverified(got[2]?.type ?? PickupType.Grey))
    }))

  it.effect("stops at the last day Irado publishes, never extrapolated", () =>
    Effect.gen(function*() {
      const c = yield* collector()
      assert.deepStrictEqual(yield* c.schedules({ addressId: id("0000ZZ:1:"), ...range("2028-01-01", "2028-12-31") }), [])
      const across = yield* c.schedules({ addressId: id("0000ZZ:1:"), ...range("2027-12-01", "2028-03-31") })
      const last = Arr.reduce(Arr.flatMap(across, (s) => s.dates), "", (max, d) => (d > max ? d : max))
      assert.isTrue(last.startsWith("2027-12"), last)
    }).pipe(Effect.provide(Irado.layerTest())))

  it.effect("an address without a bin at the door has no pickups, and is still an address", () =>
    Effect.gen(function*() {
      const c = yield* collector()
      const [flat3] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 3 }))
      assert.deepStrictEqual(yield* c.schedules({ addressId: flat3.id, ...range("2026-12-01", "2027-12-31") }), [])
    }).pipe(Effect.provide(Irado.layerTest())))

  it.effect("an address Irado no longer knows is unavailable, never 'no pickups'", () =>
    Effect.gen(function*() {
      const exit = yield* Effect.exit((yield* collector()).schedules({ addressId: id("0000ZZ:9:"), ...range("2026-12-01", "2027-12-31") }))
      assert.isTrue(Exit.isFailure(exit))
      assert.include(JSON.stringify(exit), "unreadable response")
      assert.include(JSON.stringify(exit), "\"reason\":\"addressGone\"", "the upstream forgot the address: not a format change")
    }).pipe(Effect.provide(Irado.layerTest())))

  it.effect("refuses ids it did not make and ranges that end before they start", () =>
    Effect.gen(function*() {
      const api = yield* Irado
      for (const bad of ["/nl/0000ZZ/1/", "0000ZZ:1:a", "0000ZZ:0:", "0000ZZ:1:A-", "0000ZZ:1:AB-2", "https://elsewhere.example/0000ZZ:1:"]) {
        const exit = yield* Effect.exit(api.calendar({ addressId: id(bad), ...range("2027-01-01", "2027-01-31") }))
        assert.isTrue(Exit.isFailure(exit), bad)
      }
      const backwards = yield* Effect.exit(api.calendar({ addressId: id("0000ZZ:1:"), ...range("2027-02-01", "2027-01-01") }))
      assert.isTrue(Exit.isFailure(backwards))
    }).pipe(Effect.provide(Irado.layerTest())))
})

describe("put-out rules", () => {
  const putOutOf = (
    schedules: ReadonlyArray<{ readonly type: PickupType.PickupType; readonly putOut?: { readonly from: string; readonly instruction: string; readonly earliest?: string } }>,
    key: string
  ) => schedules.find((s) => PickupType.key(s.type) === key)?.putOut
  const all = (collectorId: string) =>
    Effect.flatMap(collector(collectorId), (c) => c.schedules({ addressId: id("0000ZZ:1:"), ...range("2026-12-01", "2027-12-31") }))

  it.effect("Vlaardingen: GFT and paper go out on the day, from 6.00, as Irado says; residual waste has no rule", () =>
    Effect.gen(function*() {
      const got = yield* all("irado-vlaardingen")
      for (const key of ["GREEN", "PAPER"]) {
        const putOut = putOutOf(got, key)
        assert.strictEqual(putOut?.from, "SameDay", key)
        assert.strictEqual(putOut?.earliest, "06:00", key)
        assert.include(putOut?.instruction, "op de ophaaldag tussen 6.00 en 7.30 uur")
      }
      assert.isUndefined(putOutOf(got, "GREY"))
    }).pipe(Effect.provide(Irado.layerTest())))

  it.effect("Schiedam: no rule, because some districts' paper is emptied in the evening and the calendar doesn't say which", () =>
    Effect.gen(function*() {
      const got = yield* all("irado-schiedam")
      assert.isTrue(Arr.every(got, (s) => s.putOut === undefined))
    }).pipe(Effect.provide(Irado.layerTest())))

  it.effect("Capelle aan den IJssel: paper goes out on the day, before 7.30, as Irado says; residual waste and GFT have no rule", () =>
    Effect.gen(function*() {
      const got = yield* all("irado-capelle")
      const paper = putOutOf(got, "PAPER")
      assert.strictEqual(paper?.from, "SameDay")
      // Irado states no earliest time for Capelle.
      assert.isUndefined(paper?.earliest)
      assert.strictEqual(paper?.instruction, "Bied de container voor 7.30 uur op de ophaaldag aan de straat of aanbiedplaats aan.")
      assert.isUndefined(putOutOf(got, "GREY"))
      assert.isUndefined(putOutOf(got, "GREEN"))
    }).pipe(Effect.provide(Irado.layerTest())))
})

describe("collectors", () => {
  it.effect("are Irado in Schiedam, Vlaardingen and Capelle aan den IJssel, with a source line; Voorne aan Zee is not theirs", () =>
    Effect.gen(function*() {
      const list = yield* collectors
      assert.deepStrictEqual(Arr.map(list, (c) => [c.id, c.name, Arr.map(c.coverage.served, (m) => m.code)]), [
        ["irado-schiedam", "Irado", ["0606"]],
        ["irado-vlaardingen", "Irado", ["0622"]],
        ["irado-capelle", "Irado", ["0502"]]
      ])
      for (const c of list) assert.include(c.attribution, "Calendar from Irado")
      const excluded = Arr.flatMap(list, (c) => c.coverage.excluded)
      // Voorne aan Zee: Irado collects no household waste there, so not even "left out" (that would say Irado collects there).
      assert.deepStrictEqual(excluded, [])
      assert.isFalse(Arr.some(list, (c) => Arr.some(c.coverage.served, (m) => m.code === "1992")))
    }).pipe(Effect.provide(Irado.layerTest())))
})
