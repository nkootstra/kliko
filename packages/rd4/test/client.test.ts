/**
 * The SDK and its collectors over the in-memory Rd4: what a person sees for
 * an address, with letters and additions, across the turn of the year and
 * Rd4's winter GFT rhythm, when Rd4 has not published a year, and how each
 * collector's put-out rules and type rules shape the answer.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Option from "effect/Option"
import * as TestClock from "effect/testing/TestClock"
import { collectors, Rd4, Registry, Testing, toCollector } from "../src/index.ts"

const DEC_13 = Date.UTC(2026, 11, 13, 9)
const query = (input: Address.AddressInput) => Effect.orDie(Address.toQuery(input))
const id = (value: string) => Address.AddressId.make(value)
const range = (from: string, to: string) => ({ from: PlainDate.PlainDate.make(from), to: PlainDate.PlainDate.make(to) })
const entry = (collectorId: string) => Option.getOrThrow(Arr.findFirst(Registry.entries, (e) => e.id === collectorId))
const collector = (collectorId = "rd4") => Effect.map(Effect.service(Rd4), (api) => toCollector(entry(collectorId), api))
const flat = (schedules: ReadonlyArray<{ readonly type: PickupType.PickupType; readonly dates: ReadonlyArray<string> }>) =>
  Arr.map(schedules, (s) => ({ type: PickupType.key(s.type), dates: [...s.dates] }))

describe("findAddresses", () => {
  it.effect("finds the address Rd4 knows, as typed, without inventing a street or town", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_13)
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
    }).pipe(Effect.provide(Rd4.layerTest())))

  it.effect("asks for exactly the letter and addition typed, and never drops them to find a calendar", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_13)
      const c = yield* collector()
      const [lettered] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "a" }))
      assert.strictEqual(lettered.id, "0000ZZ:2:A")
      const [both] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 4, houseLetter: "A", addition: "2" }))
      assert.deepStrictEqual([both.id, both.houseLetter, both.addition], ["0000ZZ:4:A2", "A", "2"])
      // Only 2A and 4A-2 exist: the bare numbers, another letter and a made-up addition are unknown.
      for (const input of [{ houseNumber: 2 }, { houseNumber: 4 }, { houseNumber: 2, houseLetter: "B" }, { houseNumber: 1, addition: "2" }]) {
        const error = yield* Effect.flip(c.findAddresses(yield* query({ postCode: "0000ZZ", ...input })))
        assert.strictEqual(error._tag, "AddressNotFound")
      }
    }).pipe(Effect.provide(Rd4.layerTest())))

  it.effect("an address whose current year Rd4 has not published is unavailable, never 'not found'", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_13)
      const rd4: Testing.FakeRd4 = { "0000ZZ:1:": Testing.published(Testing.defaultEntries, [2027]) }
      const exit = yield* Effect.exit(
        Effect.flatMap(collector(), (c) => Effect.flatMap(query({ postCode: "0000ZZ", houseNumber: 1 }), c.findAddresses)).pipe(
          Effect.provide(Rd4.layerTest(rd4))
        )
      )
      assert.isTrue(Exit.isFailure(exit))
      assert.include(JSON.stringify(exit), "CollectorUnavailable")
    }))
})

describe("schedules", () => {
  it.effect("shows Rd4's days per type, in a fixed order, with pruning-waste rounds (by appointment) left out", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector()).schedules({ addressId: id("0000ZZ:1:"), ...range("2026-12-01", "2027-12-31") })
      assert.deepStrictEqual(Arr.map(got, (s) => PickupType.key(s.type)), ["BEST-tas", "GREEN", "GREY", "PACKAGES", "PAPER", "TREE"])
      assert.isFalse(Arr.some(got, (s) => PickupType.key(s.type) === "BRANCHES"))
      const best = got.find((s) => PickupType.key(s.type) === "BEST-tas")
      assert.isTrue(PickupType.isKerbside(best?.type ?? PickupType.Grey))
      assert.strictEqual(PickupType.label(best?.type ?? PickupType.Grey).nl, "BEST-tas")
    }).pipe(Effect.provide(Rd4.layerTest())))

  it.effect("crosses the turn of the year, reading each year Rd4 publishes", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector()).schedules({ addressId: id("0000ZZ:1:"), ...range("2026-12-20", "2027-01-12") })
      assert.deepStrictEqual(flat(got), [
        { type: "BEST-tas", dates: ["2026-12-22"] },
        { type: "GREEN", dates: ["2027-01-06"] },
        { type: "GREY", dates: ["2027-01-07"] },
        { type: "PACKAGES", dates: ["2026-12-21", "2027-01-04"] },
        { type: "PAPER", dates: ["2027-01-12"] },
        { type: "TREE", dates: ["2027-01-12"] }
      ])
    }).pipe(Effect.provide(Rd4.layerTest())))

  it.effect("keeps Rd4's own GFT rhythm: every 4 weeks in winter, every 2 from March, never a constant interval", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector()).schedules({ addressId: id("0000ZZ:1:"), ...range("2026-11-01", "2027-03-31") })
      const green = got.find((s) => PickupType.key(s.type) === "GREEN")?.dates ?? []
      const gaps = Arr.map(Arr.zip(green, Arr.drop(green, 1)), ([a, b]) => PlainDate.daysBetween(a, b))
      assert.deepStrictEqual(green.map(String), ["2026-11-11", "2026-11-25", "2026-12-09", "2027-01-06", "2027-02-03", "2027-03-10", "2027-03-24"])
      assert.deepStrictEqual(gaps, [14, 14, 28, 28, 35, 14])
    }).pipe(Effect.provide(Rd4.layerTest())))

  it.effect("keeps several streams on one day, each day once, an unmapped code under its own name, and 29 February", () =>
    Effect.gen(function*() {
      const rd4: Testing.FakeRd4 = {
        "0000ZZ:5:": {
          years: {
            "2028": [
              { date: "2028-02-29", type: "gft" },
              { date: "2028-02-29", type: "pmd" },
              { date: "2028-02-29", type: "garden_waste" },
              { date: "2028-02-29", type: "gft" }
            ]
          }
        }
      }
      const got = yield* Effect.flatMap(collector(), (c) => c.schedules({ addressId: id("0000ZZ:5:"), ...range("2028-01-01", "2028-12-31") })).pipe(
        Effect.provide(Rd4.layerTest(rd4))
      )
      assert.deepStrictEqual(flat(got), [
        { type: "GREEN", dates: ["2028-02-29"] },
        { type: "PACKAGES", dates: ["2028-02-29"] },
        { type: "garden_waste", dates: ["2028-02-29"] }
      ])
      // Unmapped: "check with your collector", never a bin to put out.
      assert.isFalse(PickupType.isKerbside(got[2]?.type ?? PickupType.Grey))
    }))

  it.effect("a year Rd4 has not published is simply empty, never extrapolated", () =>
    Effect.gen(function*() {
      const c = yield* collector()
      assert.deepStrictEqual(yield* c.schedules({ addressId: id("0000ZZ:1:"), ...range("2028-01-01", "2028-12-31") }), [])
      // Published up to the last day of 2027, nothing after: the core's knownUntil stops there.
      const across = yield* c.schedules({ addressId: id("0000ZZ:1:"), ...range("2027-12-01", "2028-03-31") })
      const last = Arr.reduce(Arr.flatMap(across, (s) => s.dates), "", (max, d) => (d > max ? d : max))
      assert.isTrue(last.startsWith("2027-12"), last)
    }).pipe(Effect.provide(Rd4.layerTest())))

  it.effect("an address with shared containers has no pickups, and is still an address", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_13)
      const c = yield* collector()
      const [flat3] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 3 }))
      assert.deepStrictEqual(yield* c.schedules({ addressId: flat3.id, ...range("2026-12-01", "2027-12-31") }), [])
    }).pipe(Effect.provide(Rd4.layerTest())))

  it.effect("an address Rd4 no longer knows is unavailable, never 'no pickups'", () =>
    Effect.gen(function*() {
      const exit = yield* Effect.exit((yield* collector()).schedules({ addressId: id("0000ZZ:9:"), ...range("2026-12-01", "2027-12-31") }))
      assert.isTrue(Exit.isFailure(exit))
      assert.include(JSON.stringify(exit), "unreadable response")
      assert.include(JSON.stringify(exit), "\"reason\":\"addressGone\"", "the upstream forgot the address: not a format change")
    }).pipe(Effect.provide(Rd4.layerTest())))

  it.effect("a home Rd4 knows only from this year has no days in last year's look-back, never an error", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(Date.UTC(2027, 0, 10, 9))
      const rd4: Testing.FakeRd4 = { "0000ZZ:5:": { ...Testing.published(Testing.defaultEntries, [2026, 2027]), knownFrom: 2027 } }
      const got = yield* Effect.flatMap(collector(), (c) => c.schedules({ addressId: id("0000ZZ:5:"), ...range("2026-11-01", "2027-12-31") })).pipe(
        Effect.provide(Rd4.layerTest(rd4))
      )
      const days = Arr.flatMap(got, (s) => s.dates)
      assert.isAbove(days.length, 0)
      assert.isTrue(days.every((day) => day.slice(0, 4) === "2027"))
      // This year's "no such address" is still an error, never "no pickups".
      const thisYear = yield* Effect.exit(Effect.flatMap(collector(), (c) => c.schedules({ addressId: id("0000ZZ:5:"), ...range("2027-01-01", "2027-12-31") })).pipe(
        Effect.provide(Rd4.layerTest({ "0000ZZ:5:": { ...Testing.published(Testing.defaultEntries, [2027]), knownFrom: 2028 } }))
      ))
      assert.isTrue(Exit.isFailure(thisYear))
    }))

  it.effect("refuses ids it did not make and ranges that end before they start", () =>
    Effect.gen(function*() {
      const api = yield* Rd4
      for (const bad of ["/nl/0000ZZ/1/", "0000ZZ:1:a", "0000ZZ:0:", "https://elsewhere.example/0000ZZ:1:"]) {
        const exit = yield* Effect.exit(api.calendar({ addressId: id(bad), ...range("2027-01-01", "2027-01-31") }))
        assert.isTrue(Exit.isFailure(exit), bad)
      }
      const backwards = yield* Effect.exit(api.calendar({ addressId: id("0000ZZ:1:"), ...range("2027-02-01", "2027-01-01") }))
      assert.isTrue(Exit.isFailure(backwards))
    }).pipe(Effect.provide(Rd4.layerTest())))
})

describe("put-out rules", () => {
  const putOutOf = (schedules: ReadonlyArray<{ readonly type: PickupType.PickupType; readonly putOut?: { readonly from: string; readonly instruction: string } }>, key: string) =>
    schedules.find((s) => PickupType.key(s.type) === key)?.putOut

  it.effect("Rd4 quotes its own rule only where one code means one way of putting out: BEST-tas, PMD bag, Christmas tree", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector()).schedules({ addressId: id("0000ZZ:1:"), ...range("2026-12-01", "2027-12-31") })
      assert.include(putOutOf(got, "BEST-tas")?.instruction, "uiterlijk om 08.00 uur")
      assert.strictEqual(putOutOf(got, "BEST-tas")?.from, "EveningBefore")
      assert.include(putOutOf(got, "PACKAGES")?.instruction, "PMD-zak")
      assert.include(putOutOf(got, "TREE")?.instruction, "7.00 uur")
      // Container, bucket or bag: Rd4's code doesn't say which, so no rule is quoted (the evening before, which all allow).
      for (const key of ["GREY", "GREEN", "PAPER"]) assert.isUndefined(putOutOf(got, key), key)
    }).pipe(Effect.provide(Rd4.layerTest())))

  it.effect("Maastricht's residual waste and GFT are never 'tonight': same day, with both neighbourhoods' rules quoted", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector("maastricht")).schedules({ addressId: id("0000ZZ:1:"), ...range("2026-12-01", "2027-12-31") })
      for (const key of ["GREY", "GREEN"]) {
        const putOut = putOutOf(got, key)
        assert.strictEqual(putOut?.from, "SameDay", key)
        assert.include(putOut?.instruction, "Binnenstad: op de ophaaldag tussen 17.00 en 19.00 uur")
        assert.include(putOut?.instruction, "Andere buurten: De avond vóór de ophaaldag vanaf 19.00 uur")
      }
      assert.strictEqual(putOutOf(got, "PACKAGES")?.from, "EveningBefore")
      assert.include(putOutOf(got, "PAPER")?.instruction, "Jekerdal")
    }).pipe(Effect.provide(Rd4.layerTest())))

  it.effect("Geul en Maas publishes no times: no rule is quoted", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector("geulenmaas")).schedules({ addressId: id("0000ZZ:1:"), ...range("2026-12-01", "2027-12-31") })
      assert.isTrue(Arr.every(got, (s) => s.putOut === undefined))
    }).pipe(Effect.provide(Rd4.layerTest())))
})

describe("collectors", () => {
  it.effect("are Rd4, the Gemeente Maastricht and Geul en Maas, with their municipalities and a source line", () =>
    Effect.gen(function*() {
      const list = yield* collectors
      assert.deepStrictEqual(Arr.map(list, (c) => [c.id, c.name, c.coverage.served.length]), [
        ["rd4", "Rd4", 10],
        ["maastricht", "Gemeente Maastricht", 1],
        ["geulenmaas", "Geul en Maas", 2]
      ])
      for (const c of list) assert.include(c.attribution, "not affiliated")
    }).pipe(Effect.provide(Rd4.layerTest())))

  // The owner's decision of 13 December 2026 (VERIFICATION.md): use the API as Rd4's own site does, and credit Rd4 on every answer.
  it.effect("the credit shown with every answer names Rd4, for each of its three collectors", () =>
    Effect.gen(function*() {
      const list = yield* collectors
      assert.deepStrictEqual(Arr.map(list, (c) => [c.id, /\bRd4\b/.test(c.attribution ?? "")]), [
        ["rd4", true],
        ["maastricht", true],
        ["geulenmaas", true]
      ])
    }).pipe(Effect.provide(Rd4.layerTest())))
})
