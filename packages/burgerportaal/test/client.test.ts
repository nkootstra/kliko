/**
 * The SDK and its collectors over the in-memory BurgerPortaal: what a person
 * sees for an address, with letters and additions, across the turn of the
 * year, up to the last published day; how an organisation's code table
 * shapes the answer; and that an address with no pickup at all is never "no
 * pickups" until the registry says that was proven.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Collector, Municipality, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import {
  Burgerportaal,
  collectors,
  collectorsOf,
  NOT_CONFIGURED,
  Registry,
  Testing,
  toCollector
} from "../src/index.ts"
import { scripted, testEntry } from "./helpers.ts"

const query = (input: Address.AddressInput) => Effect.orDie(Address.toQuery(input))
const id = (value: string) => Address.AddressId.make(value)
const range = (from: string, to: string) => ({ from: PlainDate.PlainDate.make(from), to: PlainDate.PlainDate.make(to) })
const collector = (entry: Registry.Entry = testEntry()) => Effect.map(Effect.service(Burgerportaal), (api) => toCollector(entry, api))
const flat = (schedules: ReadonlyArray<{ readonly type: PickupType.PickupType; readonly dates: ReadonlyArray<string> }>) =>
  Arr.map(schedules, (s) => ({ type: PickupType.key(s.type), dates: [...s.dates] }))
const failure = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.map(Effect.exit(effect), (exit) => (Exit.isFailure(exit) ? JSON.stringify(exit.cause) : "succeeded"))

describe("findAddresses", () => {
  it.effect("finds the address with BurgerPortaal's street and town", () =>
    Effect.gen(function*() {
      const [address] = yield* (yield* collector()).findAddresses(yield* query({ postCode: "0000 zz", houseNumber: 1 }))
      assert.deepStrictEqual(address, {
        id: id("0000ZZ:1::"),
        street: "Teststraat",
        houseNumber: "1",
        houseLetter: null,
        addition: null,
        postCode: "0000ZZ",
        city: "Testdorp"
      })
    }).pipe(Effect.provide(Burgerportaal.layerTest())))

  it.effect("matches the letter or addition exactly, and never drops one or takes another row", () =>
    Effect.gen(function*() {
      const c = yield* collector()
      const [a] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "a" }))
      assert.deepStrictEqual([a.id, a.houseLetter, a.addition], ["0000ZZ:2:A:", "A", null])
      const [twelve] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 6, addition: "12" }))
      assert.deepStrictEqual([twelve.id, twelve.houseLetter, twelve.addition], ["0000ZZ:6::12", null, "12"])
      // 2 has only A and B, 6 only 12, 1 only the bare number: none of these is a unit BurgerPortaal lists.
      for (
        const input of [
          { houseNumber: 2 },
          { houseNumber: 2, houseLetter: "C" },
          { houseNumber: 6 },
          { houseNumber: 6, addition: "1" },
          { houseNumber: 1, houseLetter: "A" },
          { houseNumber: 9 }
        ]
      ) {
        const error = yield* Effect.flip(c.findAddresses(yield* query({ postCode: "0000ZZ", ...input })))
        assert.strictEqual(error._tag, "AddressNotFound", JSON.stringify(input))
      }
    }).pipe(Effect.provide(Burgerportaal.layerTest())))

  it.effect("two rows that can't be told apart are not found, never the first or the last", () =>
    Effect.gen(function*() {
      const c = yield* collector()
      const error = yield* Effect.flip(c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 7, houseLetter: "A" })))
      assert.strictEqual(error._tag, "AddressNotFound")
    }).pipe(Effect.provide(Burgerportaal.layerTest({
      [Testing.FAKE_ORGANISATION]: [
        { postCode: "0000ZZ", houseNumber: 7, addition: "A", municipalityId: "0344", pickups: Testing.defaultPickups },
        { postCode: "0000ZZ", houseNumber: 7, addition: "a", municipalityId: "0344", pickups: Testing.defaultPickups }
      ]
    }))))

  // Albrandswaard's building: a letter with an addition (A, 12) and an addition alone (A12) read the same once joined.
  // BurgerPortaal writes the first "A 12" and the second "A12"; each query gets its own row, by that writing alone.
  it.effect("a letter with an addition and an addition alone that read the same are told apart by how they are written", () =>
    Effect.gen(function*() {
      const c = yield* collector()
      const both = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 7, houseLetter: "A", addition: "12" }))
      const alone = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 7, addition: "A12" }))
      assert.deepStrictEqual([both.length, alone.length], [1, 1])
      const types = (found: typeof both) =>
        Effect.map(
          c.schedules({ addressId: found[0]?.id ?? id("0000ZZ:7::"), ...range("2027-01-01", "2027-12-31") }),
          (schedules) => Arr.map(flat(schedules), (s) => `${s.type} ${s.dates.join(",")}`)
        )
      // Each unit's own calendar: the GFT row is the letter with an addition, the paper row the addition alone.
      assert.deepStrictEqual(yield* types(both), ["GREEN 2027-01-12"])
      assert.deepStrictEqual(yield* types(alone), ["PAPER 2027-01-13"])
    }).pipe(Effect.provide(Burgerportaal.layerTest({
      [Testing.FAKE_ORGANISATION]: [
        { postCode: "0000ZZ", houseNumber: 7, addition: "A 12", municipalityId: "0344", pickups: [{ date: "2027-01-12", fraction: "GFT" }] },
        { postCode: "0000ZZ", houseNumber: 7, addition: "A12", municipalityId: "0344", pickups: [{ date: "2027-01-13", fraction: "PAPIER" }] }
      ]
    }))))

  it.effect("two rows written the same way are still not found, even when they read the same as another", () =>
    Effect.gen(function*() {
      const c = yield* collector()
      const error = yield* Effect.flip(c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 7, houseLetter: "A", addition: "12" })))
      assert.strictEqual(error._tag, "AddressNotFound")
    }).pipe(Effect.provide(Burgerportaal.layerTest({
      [Testing.FAKE_ORGANISATION]: [
        { postCode: "0000ZZ", houseNumber: 7, addition: "A 12", municipalityId: "0344", pickups: Testing.defaultPickups },
        { postCode: "0000ZZ", houseNumber: 7, addition: "a 12", municipalityId: "0344", pickups: Testing.defaultPickups },
        { postCode: "0000ZZ", houseNumber: 7, addition: "A12", municipalityId: "0344", pickups: Testing.defaultPickups }
      ]
    }))))

  it.effect("a row for another postcode is never the address, even with the same number and addition", () =>
    Effect.gen(function*() {
      const row = { addressId: "x", addition: "", street: "Teststraat", city: "Testdorp", housenumber: 1, municipalityId: "0344", latitude: 0, longitude: 0 }
      const { layer } = yield* scripted({ address: [{ json: [{ ...row, zipcode: "0001ZZ" }] }, { json: [{ ...row, zipcode: "0000ZZ" }] }] })
      const outcomes = yield* Effect.gen(function*() {
        const c = yield* collector()
        const q = yield* query({ postCode: "0000ZZ", houseNumber: 1 })
        const other = yield* Effect.flip(c.findAddresses(q))
        const same = yield* c.findAddresses(q)
        return [other._tag, same.length]
      }).pipe(Effect.provide(layer))
      assert.deepStrictEqual(outcomes, ["AddressNotFound", 1])
    }))

  it.effect("an address BurgerPortaal places in a municipality this collector doesn't serve is unavailable, not found elsewhere", () =>
    Effect.gen(function*() {
      const c = yield* collector(testEntry({ served: [Municipality.make("0758", "Breda")] }))
      const result = yield* failure(c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 1 })))
      assert.include(result, "a municipality this collector does not serve")
    }).pipe(Effect.provide(Burgerportaal.layerTest())))
})

describe("schedules", () => {
  it.effect("shows the days per type under the organisation's code table, in a fixed order", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector()).schedules({ addressId: id("0000ZZ:1::"), ...range("2026-12-01", "2027-12-31") })
      assert.deepStrictEqual(Arr.map(got, (s) => PickupType.key(s.type)), ["GREEN", "PAPER", "TREE"])
    }).pipe(Effect.provide(Burgerportaal.layerTest())))

  it.effect("crosses the turn of the year, inside the range only", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector()).schedules({ addressId: id("0000ZZ:1::"), ...range("2026-12-28", "2027-01-10") })
      assert.deepStrictEqual(flat(got), [
        { type: "GREEN", dates: ["2026-12-31", "2027-01-07"] },
        { type: "PAPER", dates: ["2027-01-06"] },
        { type: "TREE", dates: ["2027-01-08"] }
      ])
    }).pipe(Effect.provide(Burgerportaal.layerTest())))

  it.effect("a code the table doesn't list is 'check with your collector', and a skipped code is left out", () =>
    Effect.gen(function*() {
      const c = yield* collector(testEntry({ codes: { GFT: "GREEN", KERST: "SKIP" } }))
      const got = yield* c.schedules({ addressId: id("0000ZZ:1::"), ...range("2027-01-01", "2027-01-31") })
      assert.deepStrictEqual(Arr.map(got, (s) => PickupType.key(s.type)), ["GREEN", "PAPIER"])
      const paper = got[1]?.type ?? PickupType.Grey
      assert.isTrue(PickupType.isUnverified(paper))
      assert.isFalse(PickupType.isKerbside(paper))
    }).pipe(Effect.provide(Burgerportaal.layerTest())))

  it.effect("stops at the last day BurgerPortaal publishes, never extrapolated", () =>
    Effect.gen(function*() {
      const c = yield* collector()
      assert.deepStrictEqual(yield* c.schedules({ addressId: id("0000ZZ:1::"), ...range("2028-01-01", "2028-12-31") }), [])
    }).pipe(Effect.provide(Burgerportaal.layerTest())))

  it.effect("a mobile drop-off is shown, and is not a bin to put out", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector()).schedules({ addressId: id("0000ZZ:5::"), ...range("2026-12-01", "2027-12-31") })
      assert.deepStrictEqual(flat(got), [{ type: "MOBILE_DROP_OFF", dates: ["2027-02-10"] }])
      assert.isFalse(PickupType.isKerbside(got[0]?.type ?? PickupType.Grey))
    }).pipe(Effect.provide(Burgerportaal.layerTest())))

  it.effect("an address with no pickup at all is unavailable until the registry says that was proven, never 'no pickups'", () =>
    Effect.gen(function*() {
      const unproven = yield* collector()
      const result = yield* failure(unproven.schedules({ addressId: id("0000ZZ:3::"), ...range("2026-12-01", "2027-12-31") }))
      assert.include(result, "no days are listed for this address")
      assert.include(result, "\"transient\":false")
      assert.include(result, "\"reason\":\"noDays\"")
      const proven = yield* collector(testEntry({ emptyCalendar: "NoKerbside" }))
      assert.deepStrictEqual(yield* proven.schedules({ addressId: id("0000ZZ:3::"), ...range("2026-12-01", "2027-12-31") }), [])
    }).pipe(Effect.provide(Burgerportaal.layerTest())))

  it.effect("an address whose only pickups are skipped codes is the same as one with none", () =>
    Effect.gen(function*() {
      const unproven = yield* collector(testEntry({ codes: { KCA: "SKIP" } }))
      const result = yield* failure(unproven.schedules({ addressId: id("0000ZZ:5::"), ...range("2026-12-01", "2027-12-31") }))
      assert.include(result, "no days are listed for this address")
      const proven = yield* collector(testEntry({ codes: { KCA: "SKIP" }, emptyCalendar: "NoKerbside" }))
      assert.deepStrictEqual(yield* proven.schedules({ addressId: id("0000ZZ:5::"), ...range("2026-12-01", "2027-12-31") }), [])
    }).pipe(Effect.provide(Burgerportaal.layerTest())))

  it.effect("a range with no days at an address that has others is no pickups in that range, not an error", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector()).schedules({ addressId: id("0000ZZ:5::"), ...range("2027-03-01", "2027-03-31") })
      assert.deepStrictEqual(got, [])
    }).pipe(Effect.provide(Burgerportaal.layerTest())))

  it.effect("an address BurgerPortaal no longer lists is unavailable, never 'no pickups'", () =>
    Effect.gen(function*() {
      const result = yield* failure((yield* collector()).schedules({ addressId: id("0000ZZ:9::"), ...range("2026-12-01", "2027-12-31") }))
      assert.include(result, "unreadable response")
      assert.include(result, "\"reason\":\"addressGone\"", "the upstream forgot the address: not a format change")
    }).pipe(Effect.provide(Burgerportaal.layerTest())))

  it.effect("the calendar of an address BurgerPortaal now places in a municipality this collector doesn't serve is unavailable", () =>
    Effect.gen(function*() {
      const c = yield* collector(testEntry({ served: [Municipality.make("0758", "Breda")] }))
      const result = yield* failure(c.schedules({ addressId: id("0000ZZ:1::"), ...range("2026-12-01", "2027-12-31") }))
      assert.include(result, "calendar: the address is in a municipality this collector does not serve")
    }).pipe(Effect.provide(Burgerportaal.layerTest())))

  it.effect("refuses ids it did not make and ranges that end before they start", () =>
    Effect.gen(function*() {
      const api = yield* Burgerportaal
      for (const bad of ["0000ZZ:1:", "0000ZZ:1:a:", "0000ZZ:0::", "0000ZZ:1:AB:", "4520488125:0000ZZ:1::", "https://elsewhere.example/0000ZZ:1::"]) {
        const exit = yield* Effect.exit(api.calendar(Testing.FAKE_ORGANISATION, { addressId: id(bad), ...range("2027-01-01", "2027-01-31") }))
        assert.isTrue(Exit.isFailure(exit), bad)
      }
      const backwards = yield* Effect.exit(api.calendar(Testing.FAKE_ORGANISATION, { addressId: id("0000ZZ:1::"), ...range("2027-02-01", "2027-01-01") }))
      assert.isTrue(Exit.isFailure(backwards))
    }).pipe(Effect.provide(Burgerportaal.layerTest())))
})

describe("collectors", () => {
  it.effect("serve exactly the municipalities their live admission proved, and nothing for any other organisation", () =>
    Effect.gen(function*() {
      const list = yield* collectors
      assert.deepStrictEqual(Arr.map(list, (c) => c.id), [
        "bar-afvalbeheer",
        "gemeente-assen",
        "bat",
        "gemeente-breda",
        "gemeente-groningen",
        "gemeente-leiden",
        "gemeente-nijkerk",
        "rmn",
        "gemeente-utrecht"
      ])
      for (const c of list) assert.include(c.attribution, "through 21south's BurgerPortaal")
      // The admission record (VERIFICATION.md): each organisation's served municipalities and dated starts.
      const ADMITTED: Record<string, { readonly served: ReadonlyArray<string>; readonly starts: ReadonlyArray<string> }> = {
        rmn: { served: ["0308", "0312", "0353", "0356", "0342", "0355", "0321"], starts: ["0321"] },
        "gemeente-assen": { served: ["0106"], starts: [] },
        bat: { served: ["0855", "0824", "0785"], starts: ["0824"] },
        "gemeente-breda": { served: ["0758", "1959", "1709"], starts: [] },
        "bar-afvalbeheer": { served: ["0489", "0613", "0597"], starts: [] },
        "gemeente-leiden": { served: ["0546"], starts: [] }
      }
      for (const c of list) {
        const admitted = ADMITTED[c.id] ?? { served: [], starts: [] }
        assert.deepStrictEqual(Arr.map(c.coverage.served, (m) => m.code), admitted.served, c.id)
        assert.deepStrictEqual(Arr.map(c.coverage.starts ?? [], (x) => x.municipality.code), admitted.starts, c.id)
      }
      // Utrecht, Groningen and Nijkerk stay left out, each with its reason.
      for (const id of ["gemeente-utrecht", "gemeente-groningen", "gemeente-nijkerk"]) {
        assert.isAbove(list.find((c) => c.id === id)?.coverage.excluded.length ?? 0, 0, id)
      }
      // And every one answers an address with no pickup at all as unavailable, never "no pickups".
      assert.isTrue(Arr.every(Registry.entries, (e) => e.emptyCalendar === "Unproven"))
    }).pipe(Effect.provide(Burgerportaal.layerTest())))

  it.effect("ask BurgerPortaal only when an address is looked up: building them sends nothing", () =>
    Effect.gen(function*() {
      const { layer, seen } = yield* scripted()
      yield* collectors.pipe(Effect.provide(layer))
      assert.deepStrictEqual(yield* seen, [])
    }))

  it.effect("without an API key they are withdrawn: served municipalities are not covered, and nothing is asked", () =>
    Effect.gen(function*() {
      const { layer, seen } = yield* scripted({}, { apiKey: null })
      yield* Effect.gen(function*() {
        const api = yield* Burgerportaal
        assert.isFalse(api.configured)
        const entry = testEntry()
        const off = Collector.withdraw(toCollector(entry, api), NOT_CONFIGURED)
        assert.deepStrictEqual(off.coverage.served, [])
        assert.deepStrictEqual(Arr.map(off.coverage.excluded, (x) => [x.municipality.code, x.reason]), [["0344", NOT_CONFIGURED]])
        // The raw collector, asked anyway, fails as switched off, without a request.
        const result = yield* failure(toCollector(entry, api).findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 1 })))
        assert.include(result, "switched off: no API key")
        assert.include(result, `"transient":false`)
        assert.include(result, `"reason":"switchedOff"`)
        // And `collectorsOf` withdraws every one, a serving one included.
        const served = yield* collectorsOf([entry])
        assert.deepStrictEqual(Arr.map(served, (c) => c.coverage.served), [[]])
        assert.deepStrictEqual(Arr.flatMap(served, (c) => Arr.map(c.coverage.excluded, (x) => [x.municipality.code, x.reason])), [["0344", NOT_CONFIGURED]])
        // And the registry's collectors withdraw every one: RMN's, Assen's, BAT's, Breda's and BAR's municipalities are not covered.
        const list = yield* collectors
        assert.isTrue(Arr.every(list, (c) => c.coverage.served.length === 0))
        assert.deepStrictEqual(
          Arr.flatMap(list, (c) => c.id === "rmn" ? Arr.map(c.coverage.excluded, (x) => `${x.municipality.code}:${x.reason}`) : []),
          Arr.map(["0308", "0312", "0353", "0356", "0342", "0355", "0321"], (code) => `${code}:${NOT_CONFIGURED}`)
        )
        assert.deepStrictEqual(
          Arr.flatMap(list, (c) => c.id === "gemeente-assen" ? Arr.map(c.coverage.excluded, (x) => `${x.municipality.code}:${x.reason}`) : []),
          [`0106:${NOT_CONFIGURED}`]
        )
        assert.deepStrictEqual(
          Arr.flatMap(list, (c) => c.id === "bat" ? Arr.map(c.coverage.excluded, (x) => `${x.municipality.code}:${x.reason}`) : []),
          [`0855:${NOT_CONFIGURED}`, `0824:${NOT_CONFIGURED}`, `0785:${NOT_CONFIGURED}`]
        )
        assert.deepStrictEqual(
          Arr.flatMap(list, (c) => c.id === "gemeente-breda" ? Arr.map(c.coverage.excluded, (x) => `${x.municipality.code}:${x.reason}`) : []),
          Arr.map(["0758", "1959", "1709"], (code) => `${code}:${NOT_CONFIGURED}`)
        )
        assert.deepStrictEqual(
          Arr.flatMap(list, (c) => c.id === "bar-afvalbeheer" ? Arr.map(c.coverage.excluded, (x) => `${x.municipality.code}:${x.reason}`) : []),
          Arr.map(["0489", "0613", "0597"], (code) => `${code}:${NOT_CONFIGURED}`)
        )
        assert.isTrue(Arr.every(list, (c) => (c.coverage.starts ?? []).length === 0), "no dated start survives the withdrawal")
      }).pipe(Effect.provide(layer))
      assert.deepStrictEqual(yield* seen, [])
    }))
})
