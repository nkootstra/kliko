/**
 * The SDK and its collector over the in-memory Reinis: what a person sees for
 * an address, with letters and additions, across the turn of the year, up to
 * the last published day, and how the stream rules shape the answer.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as TestClock from "effect/testing/TestClock"
import { collectors, NoData, Registry, Reinis, Testing, toCollector, toUnavailable, UpstreamDecodeError } from "../src/index.ts"

/** Noon on 14 December 2026 in Amsterdam: "today" for these tests, unless one says otherwise. */
const DEC_14 = Date.parse("2026-12-14T11:00:00Z")
const onDec14 = TestClock.setTime(DEC_14)

const query = (input: Address.AddressInput) => Effect.orDie(Address.toQuery(input))
const id = (value: string) => Address.AddressId.make(value)
const range = (from: string, to: string) => ({ from: PlainDate.PlainDate.make(from), to: PlainDate.PlainDate.make(to) })
const collector = Effect.map(Effect.service(Reinis), (api) => toCollector(Registry.registry, api))
const flat = (schedules: ReadonlyArray<{ readonly type: PickupType.PickupType; readonly dates: ReadonlyArray<string> }>) =>
  Arr.map(schedules, (s) => ({ type: PickupType.key(s.type), dates: [...s.dates] }))

describe("findAddresses", () => {
  it.effect("finds the address Reinis knows, as typed, with Reinis's street and town", () =>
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
      assert.strictEqual(Address.format(address), "Teststraat 1, 0000ZZ Testdorp")
    }).pipe(Effect.provide(Reinis.layerTest())))

  it.effect("asks for exactly the letter and addition typed, and never drops them to find a calendar", () =>
    Effect.gen(function*() {
      const c = yield* collector
      const [lettered] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "a" }))
      assert.strictEqual(lettered.id, "0000ZZ:2:A")
      const [both] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 4, houseLetter: "A", addition: "2" }))
      assert.deepStrictEqual([both.id, both.houseLetter, both.addition], ["0000ZZ:4:A2", "A", "2"])
      // Reinis answers the bare 4 with its unit 4A2, as the live site sometimes does: not the address asked for.
      // Neither is another letter, the letter alone, nor a made-up addition.
      for (const input of [{ houseNumber: 4 }, { houseNumber: 2 }, { houseNumber: 4, houseLetter: "A" }, { houseNumber: 2, houseLetter: "B" }, { houseNumber: 1, addition: "2" }]) {
        const error = yield* Effect.flip(c.findAddresses(yield* query({ postCode: "0000ZZ", ...input })))
        assert.strictEqual(error._tag, "AddressNotFound", JSON.stringify(input))
      }
    }).pipe(Effect.provide(Reinis.layerTest())))

  it.effect("an address outside Reinis's region, or in a municipality the registry does not serve, is not found", () =>
    Effect.gen(function*() {
      const c = yield* collector
      const outside = yield* Effect.flip(c.findAddresses(yield* query({ postCode: "0000ZY", houseNumber: 1 })))
      assert.strictEqual(outside._tag, "AddressNotFound")
      const elsewhere = yield* Effect.flip(c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 7 })))
      assert.strictEqual(elsewhere._tag, "AddressNotFound")
    }).pipe(Effect.provide(Reinis.layerTest({
      homes: { ...Testing.defaultReinis.homes, "0000ZZ:7:": { gemeente: "Testgemeente", events: Testing.defaultEvents } }
    }))))

  it.effect("a home Reinis puts in Nissewaard, which Kliko leaves out, is not found here", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip((yield* collector).findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 5 })))
      assert.strictEqual(error._tag, "AddressNotFound")
    }).pipe(Effect.provide(Reinis.layerTest())))
})

describe("schedules", () => {
  it.effect("shows Reinis's days per type, in a fixed order", () =>
    Effect.gen(function*() {
      yield* onDec14
      const got = yield* (yield* collector).schedules({ addressId: id("0000ZZ:1:"), ...range("2026-12-01", "2027-12-31") })
      assert.deepStrictEqual(Arr.map(got, (s) => PickupType.key(s.type)), ["GREEN", "GREY", "PACKAGES", "PAPER", "TREE"])
      assert.isTrue(Arr.every(got, (s) => PickupType.isKerbside(s.type)))
    }).pipe(Effect.provide(Reinis.layerTest())))

  it.effect("crosses the turn of the year", () =>
    Effect.gen(function*() {
      yield* onDec14
      const got = yield* (yield* collector).schedules({ addressId: id("0000ZZ:1:"), ...range("2026-12-28", "2027-01-15") })
      const byKey = Object.fromEntries(flat(got).map((s) => [s.type, s.dates]))
      assert.deepStrictEqual(byKey, {
        GREEN: ["2027-01-07"],
        GREY: ["2026-12-28", "2027-01-11"],
        PACKAGES: ["2026-12-29", "2027-01-12"],
        PAPER: ["2026-12-30"],
        TREE: ["2027-01-09"]
      })
    }).pipe(Effect.provide(Reinis.layerTest())))

  it.effect("keeps several streams on one day, each day once, an unknown stream under its own name, and 29 February", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(Date.parse("2027-12-14T11:00:00Z"))
      const reinis: Testing.FakeReinis = {
        homes: {
          "0000ZZ:8:": {
            gemeente: "Voorne aan Zee",
            events: [
              { date: "2028-02-29", stream: "gft" },
              { date: "2028-02-29", stream: "opk" },
              { date: "2028-02-29", stream: "textiel" },
              { date: "2028-02-29", stream: "gft" }
            ],
            publishedThrough: "2028-12-31"
          }
        }
      }
      const got = yield* Effect.flatMap(collector, (c) => c.schedules({ addressId: id("0000ZZ:8:"), ...range("2028-01-01", "2028-12-31") })).pipe(
        Effect.provide(Reinis.layerTest(reinis))
      )
      assert.deepStrictEqual(flat(got), [
        { type: "GREEN", dates: ["2028-02-29"] },
        { type: "PAPER", dates: ["2028-02-29"] },
        { type: "textiel", dates: ["2028-02-29"] }
      ])
      // Unknown: "check with your collector", never a bin to put out.
      assert.isFalse(PickupType.isKerbside(got[2]?.type ?? PickupType.Grey))
      assert.isTrue(PickupType.isUnverified(got[2]?.type ?? PickupType.Grey))
    }))

  it.effect("stops at the last day Reinis publishes, though its route repeats the rounds past it", () =>
    Effect.gen(function*() {
      yield* onDec14
      const c = yield* collector
      assert.deepStrictEqual(yield* c.schedules({ addressId: id("0000ZZ:1:"), ...range("2028-01-01", "2028-12-31") }), [])
      const across = yield* c.schedules({ addressId: id("0000ZZ:1:"), ...range("2027-12-01", "2028-03-31") })
      const last = Arr.reduce(Arr.flatMap(across, (s) => s.dates), "", (max, d) => (d > max ? d : max))
      assert.isTrue(last.startsWith("2027-12"), last)
    }).pipe(Effect.provide(Reinis.layerTest())))

  it.effect("an address Reinis says has no rounds at the door has no pickups, and is still an address", () =>
    Effect.gen(function*() {
      yield* onDec14
      const c = yield* collector
      const [flat3] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 3 }))
      assert.deepStrictEqual(yield* c.schedules({ addressId: flat3.id, ...range("2026-12-01", "2027-12-31") }), [])
    }).pipe(Effect.provide(Reinis.layerTest())))

  it.effect("an address Reinis has no collection data for is unavailable, never 'no pickups'", () =>
    Effect.gen(function*() {
      yield* onDec14
      const c = yield* collector
      const [home] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 6 }))
      const exit = yield* Effect.exit(c.schedules({ addressId: home.id, ...range("2026-12-01", "2027-12-31") }))
      assert.isTrue(Exit.isFailure(exit))
      assert.include(JSON.stringify(exit), "calendar: no collection data")
      assert.include(JSON.stringify(exit), "\"reason\":\"noDays\"")
      // Not even for one quiet day: only a whole year tells the two apart.
      const day = yield* Effect.exit(c.schedules({ addressId: home.id, ...range("2026-12-15", "2026-12-15") }))
      assert.include(JSON.stringify(day), "calendar: no collection data")
    }).pipe(Effect.provide(Reinis.layerTest())))

  it("no collection data is told apart by its tag, never by an issue's text", () => {
    // A decode failure is unreadable and lasting, whatever its issue says.
    const unreadable = toUnavailable("Reinis", new UpstreamDecodeError({ operation: "calendar", issue: "no collection data for the address" }))
    assert.deepStrictEqual([unreadable.reason, unreadable.transient], ["unreadable", false])
    const noData = toUnavailable("Reinis", new NoData({ operation: "calendar" }))
    assert.deepStrictEqual([noData.reason, noData.transient, noData.detail], ["noDays", true, "calendar: no collection data"])
  })

  it.effect("a quiet day at a home with rounds is no pickups that day", () =>
    Effect.gen(function*() {
      yield* onDec14
      // Testing.defaultEvents: nothing on the 19th or the 20th.
      const got = yield* (yield* collector).schedules({ addressId: id("0000ZZ:1:"), ...range("2026-12-19", "2026-12-20") })
      assert.deepStrictEqual(got, [])
    }).pipe(Effect.provide(Reinis.layerTest())))

  it.effect("a home whose published days end soon shows them up to that day, and none after", () =>
    Effect.gen(function*() {
      yield* onDec14
      const got = yield* (yield* collector).schedules({ addressId: id("0000ZZ:8:"), ...range("2026-12-14", "2027-12-15") })
      const last = Arr.reduce(Arr.flatMap(got, (s) => s.dates), "", (max, d) => (d > max ? d : max))
      assert.strictEqual(last, "2027-01-09")
    }).pipe(Effect.provide(Reinis.layerTest({
      homes: { ...Testing.defaultReinis.homes, "0000ZZ:8:": { gemeente: "Voorne aan Zee", events: Testing.defaultEvents, publishedThrough: "2027-01-09" } }
    }))))

  it.effect("a home whose published days ended before today is unavailable, never 'no pickups'", () =>
    Effect.gen(function*() {
      yield* onDec14
      const exit = yield* Effect.exit((yield* collector).schedules({ addressId: id("0000ZZ:8:"), ...range("2026-12-14", "2027-12-15") }))
      assert.include(JSON.stringify(exit), "calendar: no collection data")
    }).pipe(Effect.provide(Reinis.layerTest({
      homes: { ...Testing.defaultReinis.homes, "0000ZZ:8:": { gemeente: "Voorne aan Zee", events: Testing.defaultEvents, publishedThrough: "2026-12-01" } }
    }))))

  it.effect("an address Reinis no longer knows is unavailable, never 'no pickups'", () =>
    Effect.gen(function*() {
      yield* onDec14
      const exit = yield* Effect.exit((yield* collector).schedules({ addressId: id("0000ZZ:9:"), ...range("2026-12-01", "2027-12-31") }))
      assert.isTrue(Exit.isFailure(exit))
      assert.include(JSON.stringify(exit), "unreadable response")
      assert.include(JSON.stringify(exit), "\"reason\":\"addressGone\"", "the upstream forgot the address: not a format change")
    }).pipe(Effect.provide(Reinis.layerTest())))

  it.effect("refuses ids it did not make and ranges that end before they start", () =>
    Effect.gen(function*() {
      yield* onDec14
      const api = yield* Reinis
      for (const bad of ["/kalender", "0000ZZ:1:a", "0000ZZ:0:", "0000ZZ:1:A-2", "0000ZZ:1:ABCDEF", "https://elsewhere.example/0000ZZ:1:"]) {
        const exit = yield* Effect.exit(api.calendar({ addressId: id(bad), ...range("2027-01-01", "2027-01-31") }))
        assert.isTrue(Exit.isFailure(exit), bad)
      }
      const backwards = yield* Effect.exit(api.calendar({ addressId: id("0000ZZ:1:"), ...range("2027-02-01", "2027-01-01") }))
      assert.isTrue(Exit.isFailure(backwards))
    }).pipe(Effect.provide(Reinis.layerTest())))
})

describe("collectors", () => {
  it.effect("is Reinis in Voorne aan Zee, with a source line; Nissewaard is left out with the reason", () =>
    Effect.gen(function*() {
      const list = yield* collectors
      assert.deepStrictEqual(Arr.map(list, (c) => [c.id, c.name, Arr.map(c.coverage.served, (m) => m.code)]), [
        ["reinis", "Reinis", ["1992"]]
      ])
      assert.include(list[0].attribution, "Calendar from Reinis")
      assert.deepStrictEqual(Arr.map(list[0].coverage.excluded, (e) => e.municipality.code), ["1930"])
      assert.include(list[0].coverage.excluded[0]?.reason ?? "", "has not published 2027")
    }).pipe(Effect.provide(Reinis.layerTest())))
})
