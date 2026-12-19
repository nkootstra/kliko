/**
 * The SDK and its collector over the in-memory Circulus: what a person sees
 * for an address, with units, letters, shared containers and the turn of the
 * year, and that two households asked about at once never share a session.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as TestClock from "effect/testing/TestClock"
import { Circulus, collectors, Registry, Testing, toCollector } from "../src/index.ts"

const query = (input: Address.AddressInput) => Effect.orDie(Address.toQuery(input))
const id = (value: string) => Address.AddressId.make(value)
const range = (from: string, to: string) => ({ from: PlainDate.PlainDate.make(from), to: PlainDate.PlainDate.make(to) })
const collector = Effect.map(Effect.service(Circulus), (api) => toCollector(Registry.registry, api))
const keys = (schedules: ReadonlyArray<{ readonly type: PickupType.PickupType }>) => Arr.map(schedules, (s) => PickupType.key(s.type))

describe("findAddresses", () => {
  it.effect("finds a home with its street and town, under an id Kliko builds", () =>
    Effect.gen(function*() {
      const [address] = yield* (yield* collector).findAddresses(yield* query({ postCode: "0000 zz", houseNumber: 2 }))
      assert.deepStrictEqual(address, {
        id: id("0000ZZ:2:"),
        street: "Teststraat",
        houseNumber: "2",
        houseLetter: null,
        addition: null,
        postCode: "0000ZZ",
        city: "Testdorp"
      })
    }).pipe(Effect.provide(Circulus.layerTest())))

  it.effect("chooses exactly the unit asked for at a number with several, and refuses the bare number", () =>
    Effect.gen(function*() {
      const c = yield* collector
      const [a] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 1, houseLetter: "a" }))
      assert.strictEqual(a.id, "0000ZZ:1:A")
      const [b] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 1, houseLetter: "B" }))
      assert.strictEqual(b.id, "0000ZZ:1:B")
      for (const input of [{ houseNumber: 1 }, { houseNumber: 1, houseLetter: "C" }, { houseNumber: 1, houseLetter: "A", addition: "2" }]) {
        const error = yield* Effect.flip(c.findAddresses(yield* query({ postCode: "0000ZZ", ...input })))
        assert.strictEqual(error._tag, "AddressNotFound")
      }
    }).pipe(Effect.provide(Circulus.layerTest())))

  it.effect("never drops a letter Circulus does not hold to find a calendar", () =>
    Effect.gen(function*() {
      // Circulus holds 3 as one unit without a letter: 3A is not confirmed.
      const error = yield* Effect.flip((yield* collector).findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 3, houseLetter: "A" })))
      assert.strictEqual(error._tag, "AddressNotFound")
    }).pipe(Effect.provide(Circulus.layerTest())))

  it.effect("an address Circulus does not know, or puts outside the registry, is not found", () =>
    Effect.gen(function*() {
      const c = yield* collector
      for (const houseNumber of [9, 5]) {
        const error = yield* Effect.flip(c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber })))
        assert.strictEqual(error._tag, "AddressNotFound")
      }
    }).pipe(Effect.provide(Circulus.layerTest())))
})

describe("schedules", () => {
  it.effect("shows the containers, the tree round, and a collection on request as 'check with Circulus'", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector).schedules({ addressId: id("0000ZZ:2:"), ...range("2026-12-01", "2027-12-31") })
      assert.deepStrictEqual(keys(got), ["BEST-tas op afroep", "GREEN", "GREY", "PACKAGES", "PAPER", "TREE"])
      const onRequest = got[0]?.type ?? PickupType.Grey
      assert.isTrue(PickupType.isUnverified(onRequest))
      assert.isFalse(PickupType.isKerbside(onRequest))
      assert.strictEqual(got[1]?.dates.length, Testing.every("2026-12-14", 14, "2027-12-31").length)
    }).pipe(Effect.provide(Circulus.layerTest())))

  it.effect("crosses the turn of the year and keeps the range", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector).schedules({ addressId: id("0000ZZ:2:"), ...range("2026-12-26", "2027-01-12") })
      assert.deepStrictEqual(Arr.map(got, (s) => ({ type: PickupType.key(s.type), dates: [...s.dates] })), [
        { type: "GREEN", dates: ["2026-12-28", "2027-01-11"] },
        { type: "GREY", dates: ["2027-01-14"].filter((d) => d <= "2027-01-12") },
        { type: "PACKAGES", dates: ["2026-12-29", "2027-01-12"] },
        { type: "TREE", dates: ["2027-01-09"] }
      ].filter((s) => s.dates.length > 0))
    }).pipe(Effect.provide(Circulus.layerTest())))

  it.effect("reads the calendar of the unit asked for", () =>
    Effect.gen(function*() {
      const homes: Testing.FakeCirculus = [
        ...Testing.defaultHomes.filter((h) => h.houseNumber !== 1),
        { ...Testing.defaultHomes[1]!, streams: { GFT: ["2027-03-01"] } },
        { ...Testing.defaultHomes[2]!, streams: { REST: ["2027-03-02"] } }
      ]
      const c = toCollector(Registry.registry, yield* Effect.provide(Effect.service(Circulus), Circulus.layerTest(homes)))
      const a = yield* c.schedules({ addressId: id("0000ZZ:1:A"), ...range("2027-01-01", "2027-12-31") })
      const b = yield* c.schedules({ addressId: id("0000ZZ:1:B"), ...range("2027-01-01", "2027-12-31") })
      assert.deepStrictEqual(keys(a), ["GREEN"])
      assert.deepStrictEqual(keys(b), ["GREY"])
    }))

  it.effect("shows a later year only once Circulus has published its calendar file, never the days it lists ahead", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(Date.UTC(2027, 5, 1, 10))
      const withStreams = (streams: Readonly<Record<string, ReadonlyArray<string>>>, unpublished: ReadonlyArray<number> = [2028]) =>
        Effect.gen(function*() {
          const homes: Testing.FakeCirculus = [{ ...Testing.defaultHomes[0]!, streams, unpublished }]
          const c = toCollector(Registry.registry, yield* Effect.provide(Effect.service(Circulus), Circulus.layerTest(homes)))
          const got = yield* c.schedules({ addressId: id("0000ZZ:2:"), ...range("2027-12-01", "2028-01-31") })
          return Arr.flatMap(got, (s) => [...s.dates])
        })
      // The JSON lists 2028 days, even past January, but the 2028 file is empty: only 2027 shows.
      assert.deepStrictEqual(yield* withStreams({ GFT: ["2027-12-27", "2028-01-03", "2028-01-17"], PAP: ["2028-01-20"] }), ["2027-12-27"])
      // Once the 2028 file is published, its days show.
      assert.deepStrictEqual(yield* withStreams({ GFT: ["2027-12-27", "2028-01-03"] }, []), ["2027-12-27", "2028-01-03"])
      // The current year always shows.
      yield* TestClock.setTime(Date.UTC(2028, 0, 2, 10))
      assert.deepStrictEqual(yield* withStreams({ GFT: ["2028-01-03"] }), ["2028-01-03"])
    }))

  it.effect("a home with only shared containers has no pickups, not an error", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector).schedules({ addressId: id("0000ZZ:4:"), ...range("2026-12-01", "2027-12-31") })
      assert.deepStrictEqual(got, [])
    }).pipe(Effect.provide(Circulus.layerTest())))

  it.effect("a home Circulus no longer knows is unavailable, never 'no pickups'", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip((yield* collector).schedules({ addressId: id("0000ZZ:9:"), ...range("2027-01-01", "2027-01-31") }))
      assert.strictEqual(error._tag, "CollectorUnavailable")
      assert.strictEqual(error._tag === "CollectorUnavailable" ? error.reason : error._tag, "addressGone")
    }).pipe(Effect.provide(Circulus.layerTest())))

  it.effect("keeps two households apart when asked about at once", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(Date.UTC(2027, 0, 1, 10))
      const homes: Testing.FakeCirculus = Arr.map(Arr.range(10, 29), (n) => ({
        postCode: "0000ZZ",
        houseNumber: n,
        street: "Teststraat",
        town: "TESTDORP",
        municipalityId: 2,
        municipality: "Apeldoorn",
        streams: { GFT: [`2027-01-${String(n).padStart(2, "0")}`] }
      }))
      const c = toCollector(Registry.registry, yield* Effect.provide(Effect.service(Circulus), Circulus.layerTest(homes)))
      const got = yield* Effect.forEach(
        homes,
        (h) => c.schedules({ addressId: id(`0000ZZ:${h.houseNumber}:`), ...range("2027-01-01", "2027-01-31") }),
        { concurrency: "unbounded" }
      )
      assert.deepStrictEqual(
        Arr.map(got, (s) => s[0]?.dates[0]),
        Arr.map(homes, (h) => h.streams?.["GFT"]?.[0])
      )
    }))
})

describe("collectors", () => {
  it.effect("is one collector serving the registry", () =>
    Effect.gen(function*() {
      const [c] = yield* collectors
      assert.strictEqual(c.id, "circulus")
      assert.strictEqual(c.coverage.served.length, Registry.registry.served.length)
    }).pipe(Effect.provide(Circulus.layerTest())))
})
