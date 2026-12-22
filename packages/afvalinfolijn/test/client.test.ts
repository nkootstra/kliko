/**
 * The SDK and its collectors over the in-memory Afvalinfolijn: what a person
 * sees for an address, with letters and additions, the rolling window cut at
 * the last year listed to its end, Bergen (L)'s paper ending with 2026, each
 * municipality's own stream names, and Bergen (L)'s put-out rule.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Option from "effect/Option"
import { Afvalinfolijn, collectors, Registry, Testing, toCollector } from "../src/index.ts"

const query = (input: Address.AddressInput) => Effect.orDie(Address.toQuery(input))
const id = (value: string) => Address.AddressId.make(value)
const range = (from: string, to: string) => ({ from: PlainDate.PlainDate.make(from), to: PlainDate.PlainDate.make(to) })
const entry = (collectorId: string) => Option.getOrThrow(Arr.findFirst(Registry.entries, (e) => e.id === collectorId))
const collector = (collectorId = "bergenlimburg") => Effect.map(Effect.service(Afvalinfolijn), (api) => toCollector(entry(collectorId), api))
const flat = (schedules: ReadonlyArray<{ readonly type: PickupType.PickupType; readonly dates: ReadonlyArray<string> }>) =>
  Arr.map(schedules, (s) => ({ type: PickupType.key(s.type), dates: [...s.dates] }))
const lastDay = (schedules: ReadonlyArray<{ readonly dates: ReadonlyArray<string> }>) =>
  Arr.reduce(Arr.flatMap(schedules, (s) => s.dates), "", (max, d) => (d > max ? d : max))

describe("findAddresses", () => {
  it.effect("finds the address as typed, with the street and town Afvalinfolijn names", () =>
    Effect.gen(function*() {
      const [address] = yield* (yield* collector()).findAddresses(yield* query({ postCode: "0000 zz", houseNumber: 1 }))
      assert.deepStrictEqual(address, {
        id: id("42:1001"),
        street: "Teststraat",
        houseNumber: "1",
        houseLetter: null,
        addition: null,
        postCode: "0000ZZ",
        city: "Testdorp"
      })
      assert.strictEqual(Address.format(address), "Teststraat 1, 0000ZZ Testdorp")
    }).pipe(Effect.provide(Afvalinfolijn.layerTest())))

  it.effect("finds exactly the letter and addition typed, and never another household's", () =>
    Effect.gen(function*() {
      const c = yield* collector()
      const [lettered] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "a" }))
      assert.deepStrictEqual([lettered.id, lettered.houseLetter, lettered.addition], ["42:1002", "A", null])
      const [both] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 4, houseLetter: "A", addition: "2" }))
      assert.deepStrictEqual([both.id, both.houseLetter, both.addition], ["42:1004", "A", "2"])
      // 3 exists, 3B does not; only 2A and 4A-2 exist at 2 and 4: none of these is found.
      for (const input of [{ houseNumber: 3, houseLetter: "B" }, { houseNumber: 2 }, { houseNumber: 4, houseLetter: "A" }, { houseNumber: 2, houseLetter: "B" }, { houseNumber: 1, addition: "2" }, { houseNumber: 9 }]) {
        const error = yield* Effect.flip(c.findAddresses(yield* query({ postCode: "0000ZZ", ...input })))
        assert.strictEqual(error._tag, "AddressNotFound", JSON.stringify(input))
      }
    }).pipe(Effect.provide(Afvalinfolijn.layerTest())))

  it.effect("reads Oosterhout's postcodes with a space", () =>
    Effect.gen(function*() {
      const [address] = yield* (yield* collector("oosterhout")).findAddresses(yield* query({ postCode: "0001ZZ", houseNumber: 1 }))
      assert.deepStrictEqual([address.id, address.postCode], ["57:2001", "0001ZZ"])
    }).pipe(Effect.provide(Afvalinfolijn.layerTest())))

  it.effect("an address the API places in another municipality on the platform is unavailable, never answered", () =>
    Effect.gen(function*() {
      const exit = yield* Effect.exit(
        Effect.flatMap(collector("oosterhout"), (c) => Effect.flatMap(query({ postCode: "0000ZZ", houseNumber: 1 }), c.findAddresses))
      )
      assert.isTrue(Exit.isFailure(exit))
      assert.include(JSON.stringify(exit), "CollectorUnavailable")
      assert.include(JSON.stringify(exit), "\"reason\":\"outOfArea\"")
    }).pipe(Effect.provide(Afvalinfolijn.layerTest())))
})

describe("schedules", () => {
  it.effect("shows the days per type, in a fixed order, under the municipality's own stream names", () =>
    Effect.gen(function*() {
      const bergen = yield* (yield* collector()).schedules({ addressId: id("42:1001"), ...range("2026-12-14", "2027-12-31") })
      assert.deepStrictEqual(Arr.map(bergen, (s) => PickupType.key(s.type)), ["GREEN", "GREY", "MOBILE_DROP_OFF", "PACKAGES", "PAPER"])
      const oosterhout = yield* (yield* collector("oosterhout")).schedules({ addressId: id("57:2001"), ...range("2026-12-14", "2027-12-31") })
      assert.deepStrictEqual(Arr.map(oosterhout, (s) => PickupType.key(s.type)), ["GREEN", "GREY", "PACKAGES", "PAPER"])
    }).pipe(Effect.provide(Afvalinfolijn.layerTest())))

  it.effect("ends at 31 December of the last year listed to its end, never the window's run-over into the year after", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector()).schedules({ addressId: id("42:1001"), ...range("2026-12-14", "2028-12-31") })
      assert.isTrue(lastDay(got).startsWith("2027-12"), lastDay(got))
      const next = yield* (yield* collector()).schedules({ addressId: id("42:1001"), ...range("2028-01-01", "2028-01-31") })
      assert.deepStrictEqual(next, [])
    }).pipe(Effect.provide(Afvalinfolijn.layerTest())))

  it.effect("a window without a December day is shown as listed", () =>
    Effect.gen(function*() {
      const fake: Testing.FakeAfvalinfolijn = {
        "42": {
          name: "Bergen (L)",
          streams: Testing.BERGEN_STREAMS,
          addresses: [{ id: 1001, postCode: "0000ZZ", houseNumber: "1", houseLetter: "", addition: "", street: "", city: "", days: [{ date: "2027-03-01", stream: 69356 }] }]
        }
      }
      const got = yield* Effect.flatMap(collector(), (c) => c.schedules({ addressId: id("42:1001"), ...range("2027-01-01", "2027-12-31") })).pipe(
        Effect.provide(Afvalinfolijn.layerTest(fake))
      )
      assert.deepStrictEqual(flat(got), [{ type: "GREY", dates: ["2027-03-01"] }])
    }))

  it.effect("Bergen (L)'s paper ends with 2026: its last day is shown, and 2027 has no paper at all", () =>
    Effect.gen(function*() {
      const c = yield* collector()
      const december = yield* c.schedules({ addressId: id("42:1001"), ...range("2026-12-14", "2026-12-31") })
      assert.deepStrictEqual(flat(december).find((s) => s.type === "PAPER"), { type: "PAPER", dates: ["2026-12-18"] })
      const next = yield* c.schedules({ addressId: id("42:1001"), ...range("2027-01-01", "2027-12-31") })
      assert.isFalse(Arr.some(next, (s) => PickupType.key(s.type) === "PAPER"))
      // The year is still known to its end: the other streams run to December 2027.
      assert.isTrue(lastDay(next).startsWith("2027-12"), lastDay(next))
    }).pipe(Effect.provide(Afvalinfolijn.layerTest())))

  it.effect("keeps several streams on one day, each day once, and an unlisted stream under its own name", () =>
    Effect.gen(function*() {
      const fake: Testing.FakeAfvalinfolijn = {
        "42": {
          name: "Bergen (L)",
          streams: [...Testing.BERGEN_STREAMS, { id: 79999, name: "Snoeiafval" }],
          addresses: [{
            id: 1001, postCode: "0000ZZ", houseNumber: "1", houseLetter: "", addition: "", street: "", city: "",
            days: [{ date: "2028-02-29", stream: 69357 }, { date: "2028-02-29", stream: 71716 }, { date: "2028-02-29", stream: 79999 }, { date: "2028-02-29", stream: 69357 }]
          }]
        }
      }
      const got = yield* Effect.flatMap(collector(), (c) => c.schedules({ addressId: id("42:1001"), ...range("2028-01-01", "2028-12-31") })).pipe(
        Effect.provide(Afvalinfolijn.layerTest(fake))
      )
      assert.deepStrictEqual(flat(got), [
        { type: "GREEN", dates: ["2028-02-29"] },
        { type: "PACKAGES", dates: ["2028-02-29"] },
        { type: "Snoeiafval", dates: ["2028-02-29"] }
      ])
      // Unmapped: "check with your collector", never a bin to put out.
      assert.isTrue(PickupType.isUnverified(got[2]?.type ?? PickupType.Grey))
      assert.isFalse(PickupType.isKerbside(got[2]?.type ?? PickupType.Grey))
    }))

  it.effect("an address with shared containers has no pickups, and is still an address", () =>
    Effect.gen(function*() {
      const c = yield* collector()
      const [flat5] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 5 }))
      assert.deepStrictEqual(yield* c.schedules({ addressId: flat5.id, ...range("2026-12-14", "2027-12-31") }), [])
    }).pipe(Effect.provide(Afvalinfolijn.layerTest())))

  it.effect("ids the platform no longer knows are unavailable, never 'no pickups'", () =>
    Effect.gen(function*() {
      const fake: Testing.FakeAfvalinfolijn = { "42": { name: "Bergen (L)", streams: [], addresses: [] } }
      const exit = yield* Effect.exit(
        Effect.flatMap(collector(), (c) => c.schedules({ addressId: id("42:1001"), ...range("2026-12-14", "2027-12-31") })).pipe(
          Effect.provide(Afvalinfolijn.layerTest(fake))
        )
      )
      assert.isTrue(Exit.isFailure(exit))
      assert.include(JSON.stringify(exit), "unreadable response")
    }))

  it.effect("refuses ids it did not make, another municipality's ids, and ranges that end before they start", () =>
    Effect.gen(function*() {
      const api = yield* Afvalinfolijn
      for (const bad of ["0000ZZ:1:", "42:", "42:0", "0:1001", "42:1001:1", "https://elsewhere.example/42:1001"]) {
        const exit = yield* Effect.exit(api.calendar({ addressId: id(bad), ...range("2027-01-01", "2027-01-31") }))
        assert.isTrue(Exit.isFailure(exit), bad)
      }
      const backwards = yield* Effect.exit(api.calendar({ addressId: id("42:1001"), ...range("2027-02-01", "2027-01-01") }))
      assert.isTrue(Exit.isFailure(backwards))
      const elsewhere = yield* Effect.exit((yield* collector("oosterhout")).schedules({ addressId: id("42:1001"), ...range("2027-01-01", "2027-01-31") }))
      assert.isTrue(Exit.isFailure(elsewhere))
    }).pipe(Effect.provide(Afvalinfolijn.layerTest())))
})

describe("put-out rules", () => {
  const putOutOf = (schedules: ReadonlyArray<{ readonly type: PickupType.PickupType; readonly putOut?: { readonly from: string; readonly instruction: string; readonly earliest?: string } }>, key: string) =>
    schedules.find((s) => PickupType.key(s.type) === key)?.putOut

  it.effect("Bergen (L)'s grey and green containers go out the evening before, with Bergen (L)'s text quoted and no earliest time", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector()).schedules({ addressId: id("42:1001"), ...range("2026-12-14", "2027-12-31") })
      for (const key of ["GREY", "GREEN"]) {
        const putOut = putOutOf(got, key)
        assert.strictEqual(putOut?.from, "EveningBefore", key)
        assert.include(putOut?.instruction, "In de maanden juli en augustus start de inzameling om 6.30 uur. In de overige maanden om 7.30 uur.")
        assert.isUndefined(putOut?.earliest)
      }
      // Bags and drop-off days: Bergen (L) publishes no time, so none is quoted.
      for (const key of ["PACKAGES", "PAPER", "MOBILE_DROP_OFF"]) assert.isUndefined(putOutOf(got, key), key)
    }).pipe(Effect.provide(Afvalinfolijn.layerTest())))

  it.effect("Oosterhout has no put-out rule for the four regular streams", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector("oosterhout")).schedules({ addressId: id("57:2001"), ...range("2026-12-14", "2027-12-31") })
      assert.isTrue(Arr.every(got, (s) => s.putOut === undefined))
    }).pipe(Effect.provide(Afvalinfolijn.layerTest())))
})

describe("collectors", () => {
  it.effect("are the Gemeente Bergen (L) and the Gemeente Oosterhout, one municipality each, and Landsmeer left out, crediting GSD and the municipality", () =>
    Effect.gen(function*() {
      const list = yield* collectors
      assert.deepStrictEqual(Arr.map(list, (c) => [c.id, c.name, Arr.map(c.coverage.served, (m) => m.code)]), [
        ["bergenlimburg", "Gemeente Bergen (L)", ["0893"]],
        ["oosterhout", "Gemeente Oosterhout", ["0826"]],
        ["landsmeer", "Gemeente Landsmeer", []]
      ])
      for (const c of list) {
        assert.include(c.attribution, "GSD ICT-Services")
        assert.include(c.attribution, "Gemeente")
        assert.include(c.attribution, "not affiliated")
      }
    }).pipe(Effect.provide(Afvalinfolijn.layerTest())))

  // The owner's decision of 14 December 2026 (VERIFICATION.md): every answer credits the municipality's own
  // Afvalinfolijn or Afvalinzicht, by name, and GSD ICT-Services.
  it.effect("the credit shown with every answer names the municipality's own app: Afvalinfolijn or Afvalinzicht", () =>
    Effect.gen(function*() {
      const list = yield* collectors
      const app = (credit: string) => credit.includes("Afvalinzicht") ? "Afvalinzicht" : credit.includes("Afvalinfolijn") ? "Afvalinfolijn" : "none"
      assert.deepStrictEqual(Arr.map(list, (c) => [c.id, app(c.attribution ?? "")]), [
        ["bergenlimburg", "Afvalinfolijn"],
        ["oosterhout", "Afvalinzicht"],
        ["landsmeer", "Afvalinfolijn"]
      ])
    }).pipe(Effect.provide(Afvalinfolijn.layerTest())))
})
