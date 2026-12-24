/**
 * A postcode in two municipalities, one of which a collector took over from another that still serves the second:
 * the collector that took over is asked first, so an address in the first is never answered from the calendar of
 * the collector that handed it over. Uses the fake postcode 0000ZZ.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { TestClock } from "effect/testing"
import { Calendar, type Collector, FailureReason, Locator, Municipality, PickupType, PlainDate, ResponseCache, Testing } from "../src/index.ts"

const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))
const d = (date: string) => PlainDate.PlainDate.make(date)

/** Taken over on 1 January 2027. */
const x = Testing.testMunicipality
/** Still served by the collector that handed `x` over. */
const y = Municipality.make("9998", "Andergemeente")
const z = Municipality.make("9997", "Derdegemeente")

const inX = Testing.testAddress("1000000001", "1", null, null)
const inY = Testing.testAddress("1000000002", "2", null, null)
const grey = [{ type: PickupType.Grey, dates: Testing.every("2026-12-03", 7, "2027-12-30") }]
const paper = [{ type: PickupType.Paper, dates: Testing.every("2026-12-04", 7, "2027-12-31") }]

/** The collector that served `x` and `y`, hands `x` over on 31 December and still lists both. */
const old = (served: ReadonlyArray<Municipality.Municipality> = [x, y], handedOver: ReadonlyArray<Municipality.Municipality> = [x]) =>
  Testing.makeFake({
    id: "old",
    name: "Old Collector",
    entries: [{ address: inX, schedules: grey }, { address: inY, schedules: grey }],
    coverage: {
      served,
      excluded: [],
      handovers: Arr.map(handedOver, (m) => ({ municipality: m, lastDay: d("2026-12-31"), to: "Nieuw" }))
    }
  })

/** The collector that takes `m` over on 1 January and lists `entries` (by default the address in `x`). */
const taker = (id: string, m: Municipality.Municipality, entries: ReadonlyArray<Testing.FakeEntry> = [{ address: inX, schedules: paper }], extra: Partial<Collector.Coverage> = {}) =>
  Testing.makeFake({
    id,
    name: `Collector ${id}`,
    entries,
    coverage: { served: [m], excluded: [], starts: [{ municipality: m, firstDay: d("2027-01-01") }], ...extra }
  })

const calendarOver = (municipalities: ReadonlyArray<Municipality.Municipality>, ...collectors: Arr.NonEmptyReadonlyArray<Collector.WasteCollector>) =>
  Effect.flatMap(Testing.makeLocator({ "0000ZZ": municipalities }), (locator) =>
    Effect.provide(
      Effect.service(Calendar.Calendar),
      Calendar.layerOf(...collectors).pipe(
        Layer.provide(ResponseCache.layerNone),
        Layer.provide(Layer.succeed(Locator.Locator, locator))
      )
    ))

const resolved = (calendar: Calendar.Calendar["Service"], houseNumber: number, houseLetter?: string) =>
  Effect.result(Effect.map(calendar.resolve({ postCode: "0000ZZ", houseNumber, houseLetter }), (l) => `${l.collector.id} ${l.municipality.name}`))

const outcome = (calendar: Calendar.Calendar["Service"], houseNumber: number, houseLetter?: string) =>
  Effect.map(resolved(calendar, houseNumber, houseLetter), (r) => r._tag === "Success" ? r.success : r.failure._tag)

describe("a postcode across a municipality taken over and one the earlier collector still serves", () => {
  for (const order of ["old first", "new first"] as const) {
    it.effect(`on the switch day (${order}), an address in the taken-over municipality is the new collector's, one in the other the old's`, () =>
      Effect.gen(function*() {
        yield* at("2027-01-01T10:00:00Z")
        const before = yield* old()
        const after = yield* taker("new", x)
        const calendar = order === "old first" ? yield* calendarOver([x, y], before, after) : yield* calendarOver([x, y], after, before)
        assert.strictEqual(yield* outcome(calendar, 1), "new Testgemeente")
        assert.strictEqual(yield* outcome(calendar, 2), "old Andergemeente")
        // The days shown for the address in x are the new collector's.
        const house = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })
        const days = yield* calendar.pickups(house, { from: d("2027-01-01"), to: d("2027-01-10") })
        assert.isTrue(Arr.every(days, (p) => PickupType.equals(p.type, PickupType.Paper)) && days.length > 0)
      }))

    it.effect(`the day before the switch (${order}), the old collector answers for both`, () =>
      Effect.gen(function*() {
        yield* at("2026-12-31T10:00:00Z")
        const before = yield* old()
        const after = yield* taker("new", x)
        const calendar = order === "old first" ? yield* calendarOver([x, y], before, after) : yield* calendarOver([x, y], after, before)
        assert.strictEqual(yield* outcome(calendar, 1), "old Testgemeente")
        assert.strictEqual((yield* after.calls).findAddresses, 0, "the new collector is not asked before its first day")
      }))
  }

  it.effect("the switch happens at midnight in Amsterdam: 23:59 on 31 December the old collector, 00:30 on 1 January the new", () =>
    Effect.gen(function*() {
      const before = yield* old()
      const after = yield* taker("new", x)
      const calendar = yield* calendarOver([x, y], before, after)
      // 22:59:59 UTC is 23:59:59 in Amsterdam; 23:30 UTC is 00:30 on 1 January.
      yield* at("2026-12-31T22:59:59Z")
      assert.strictEqual(yield* outcome(calendar, 1), "old Testgemeente")
      yield* at("2026-12-31T23:30:00Z")
      assert.strictEqual(yield* outcome(calendar, 1), "new Testgemeente")
      assert.strictEqual(yield* outcome(calendar, 2), "old Andergemeente")
    }))

  it.effect("out of the new collector's area: the old collector is asked, and answers for the municipality it keeps", () =>
    Effect.gen(function*() {
      yield* at("2027-01-01T10:00:00Z")
      const before = yield* old()
      const after = yield* taker("new", x)
      // The new collector's upstream places the address in a municipality it does not serve (BurgerPortaal,
      // Afvalinfolijn, MijnAfvalhulp say so): never transient, and not its address.
      yield* after.setDown(true, "outOfArea")
      const calendar = yield* calendarOver([x, y], before, after)
      assert.strictEqual(yield* outcome(calendar, 2), "old Andergemeente")
      // Missed by the old collector too: not found, as on a postcode that is not shared, never the new collector's
      // outage (it said the address is not its own).
      yield* before.setEntries([])
      assert.strictEqual(yield* outcome(calendar, 2), "AddressNotFound")
    }))

  it.effect("out of area everywhere asked: not found, naming no collector", () =>
    Effect.gen(function*() {
      yield* at("2027-01-01T10:00:00Z")
      const before = yield* old()
      const after = yield* taker("new", x)
      yield* after.setDown(true, "outOfArea")
      yield* before.setDown(true, "outOfArea")
      for (const order of [[before, after], [after, before]] as const) {
        assert.strictEqual(yield* outcome(yield* calendarOver([x, y], ...order), 2), "AddressNotFound")
      }
    }))

  it.effect("after a miss at the new collector, the old collector's own answers pass through: down, not listed, ambiguous", () =>
    Effect.gen(function*() {
      yield* at("2027-01-01T10:00:00Z")
      const after = yield* taker("new", x)
      yield* after.setDown(true, "outOfArea")
      const down = yield* old()
      yield* down.setDown(true, "network")
      const failed = yield* resolved(yield* calendarOver([x, y], down, after), 2)
      assert.isTrue(failed._tag === "Failure" && failed.failure._tag === "CollectorUnavailable" && failed.failure.collector === "Old Collector")
      const units = yield* old()
      yield* units.setEntries([
        { address: Testing.testAddress("4000000001", "2", "A", null), schedules: grey },
        { address: Testing.testAddress("4000000002", "2", "B", null), schedules: grey }
      ])
      assert.strictEqual(yield* outcome(yield* calendarOver([x, y], units, after), 2), "AmbiguousAddress")
      // 0000ZZ 2 is a real address in Andergemeente, but the old collector's calendar lists some homes only there.
      const partial = yield* Testing.makeFake({
        id: "old",
        name: "Old Collector",
        entries: [],
        coverage: {
          served: [x, y],
          excluded: [],
          handovers: [{ municipality: x, lastDay: d("2026-12-31"), to: "Nieuw" }],
          unlisted: [{ municipality: y, listed: "homes with their own bins only", reason: "Andergemeente lists only homes with their own bins.", note: "Any type not listed goes to neighbourhood containers." }]
        },
        register: yield* Testing.makeRegister({
          "0000ZZ": [{ houseNumber: "2", houseLetter: "", addition: "", street: "Teststraat", city: "Testdorp", municipality: y.code }]
        })
      })
      assert.strictEqual(yield* outcome(yield* calendarOver([x, y], partial, after), 2), "NotListed")
    }))

  it.effect("any other failure at the new collector stops the search: the old collector is never asked", () =>
    Effect.gen(function*() {
      yield* at("2027-01-01T10:00:00Z")
      for (const reason of FailureReason.literals.filter((r) => r !== "outOfArea")) {
        const before = yield* old()
        const after = yield* taker("new", x)
        yield* after.setDown(true, reason)
        const calendar = yield* calendarOver([x, y], before, after)
        const failed = yield* resolved(calendar, 2)
        assert.isTrue(failed._tag === "Failure" && failed.failure._tag === "CollectorUnavailable" && failed.failure.reason === reason, reason)
        // The message names the collector that took over, for the kept municipality's residents too.
        assert.isTrue(failed._tag === "Failure" && failed.failure._tag === "CollectorUnavailable" && failed.failure.collector === "Collector new", reason)
        assert.strictEqual((yield* before.calls).findAddresses, 0, reason)
      }
    }))

  it.effect("the new collector down: an outage, never the old collector's calendar, for either address", () =>
    Effect.gen(function*() {
      yield* at("2027-01-01T10:00:00Z")
      const before = yield* old()
      const after = yield* taker("new", x)
      yield* after.setDown(true)
      const calendar = yield* calendarOver([x, y], before, after)
      assert.deepStrictEqual([yield* outcome(calendar, 1), yield* outcome(calendar, 2)], ["CollectorUnavailable", "CollectorUnavailable"])
      const down = yield* resolved(calendar, 1)
      assert.isTrue(down._tag === "Failure" && down.failure._tag === "CollectorUnavailable" && down.failure.transient)
      assert.strictEqual((yield* before.calls).findAddresses, 0)
    }))

  it.effect("ambiguous at the new collector: ambiguous, and the old collector is not asked", () =>
    Effect.gen(function*() {
      yield* at("2027-01-01T10:00:00Z")
      const before = yield* old()
      const units = [
        { address: Testing.testAddress("3000000001", "1", "A", null), schedules: paper },
        { address: Testing.testAddress("3000000002", "1", "B", null), schedules: paper }
      ]
      const after = yield* taker("new", x, units)
      const calendar = yield* calendarOver([x, y], before, after)
      assert.strictEqual(yield* outcome(calendar, 1), "AmbiguousAddress")
      assert.strictEqual((yield* before.calls).findAddresses, 0)
    }))

  it.effect("not listed at the new collector: its own NotListed, and the old collector is not asked", () =>
    Effect.gen(function*() {
      yield* at("2027-01-01T10:00:00Z")
      const before = yield* old()
      const unlisted: Municipality.Unlisted = {
        municipality: x,
        listed: "homes with their own bins only",
        reason: "Testgemeente lists only homes with their own bins.",
        note: "Any type not listed goes to neighbourhood containers."
      }
      // 0000ZZ 1 is in the register (Testgemeente), but the new collector's calendar does not list it.
      const after = yield* Testing.makeFake({
        id: "new",
        name: "Collector new",
        entries: [],
        coverage: { served: [x], excluded: [], starts: [{ municipality: x, firstDay: d("2027-01-01") }], unlisted: [unlisted] },
        register: yield* Testing.makeRegister()
      })
      const calendar = yield* calendarOver([x, y], before, after)
      assert.strictEqual(yield* outcome(calendar, 1), "NotListed")
      assert.strictEqual((yield* before.calls).findAddresses, 0)
    }))

  it.effect("two collectors taking over at once: each answers for its own address, the old one for what it still serves", () =>
    Effect.gen(function*() {
      yield* at("2027-01-01T10:00:00Z")
      const inZ = Testing.testAddress("1000000003", "3", null, null)
      const before = yield* Testing.makeFake({
        id: "old",
        name: "Old Collector",
        entries: [{ address: inX, schedules: grey }, { address: inY, schedules: grey }, { address: inZ, schedules: grey }],
        coverage: {
          served: [x, y, z],
          excluded: [],
          handovers: [{ municipality: x, lastDay: d("2026-12-31"), to: "Een" }, { municipality: y, lastDay: d("2026-12-31"), to: "Twee" }]
        }
      })
      const first = yield* taker("one", x)
      const second = yield* taker("two", y, [{ address: inY, schedules: paper }])
      // Every list order of the three.
      const orders: ReadonlyArray<Arr.NonEmptyReadonlyArray<Collector.WasteCollector>> = [
        [before, first, second], [before, second, first], [first, before, second],
        [first, second, before], [second, before, first], [second, first, before]
      ]
      for (const order of orders) {
        const calendar = yield* calendarOver([x, y, z], ...order)
        assert.deepStrictEqual(
          [yield* outcome(calendar, 1), yield* outcome(calendar, 2), yield* outcome(calendar, 3)],
          ["one Testgemeente", "two Andergemeente", "old Derdegemeente"],
          Arr.map(order, (c) => c.id).join(", ")
        )
      }
    }))

  it.effect("without a handover, the collectors are asked in their listed order, as before", () =>
    Effect.gen(function*() {
      yield* at("2027-01-01T10:00:00Z")
      const a = yield* Testing.makeFake({ id: "a", name: "A", entries: [{ address: inX, schedules: grey }], coverage: { served: [x], excluded: [] } })
      const b = yield* Testing.makeFake({ id: "b", name: "B", entries: [{ address: inX, schedules: paper }], coverage: { served: [y], excluded: [] } })
      assert.strictEqual(yield* outcome(yield* calendarOver([x, y], a, b), 1), "a Testgemeente")
      assert.strictEqual(yield* outcome(yield* calendarOver([x, y], b, a), 1), "b Andergemeente")
    }))

  it.effect("three municipalities: the old collector really down between two out-of-area answers is an outage, in either order", () =>
    Effect.gen(function*() {
      yield* at("2027-01-01T10:00:00Z")
      const before = yield* old([x, y], [x])
      const after = yield* taker("new", x)
      const third = yield* Testing.makeFake({ id: "c", name: "Collector C", entries: [], coverage: { served: [z], excluded: [] } })
      yield* after.setDown(true, "outOfArea")
      yield* before.setDown(true, "network")
      yield* third.setDown(true, "outOfArea")
      for (const order of [[after, before, third], [after, third, before]] as const) {
        const failed = yield* resolved(yield* calendarOver([x, y, z], ...order), 2)
        assert.isTrue(
          failed._tag === "Failure" && failed.failure._tag === "CollectorUnavailable" && failed.failure.reason === "network",
          Arr.map(order, (c) => c.id).join(", ")
        )
      }
    }))
})

/** Every list of `n` items drawn from `values`, in every order. */
const sequences = <A>(values: ReadonlyArray<A>, n: number): ReadonlyArray<ReadonlyArray<A>> =>
  n === 0 ? [[]] : Arr.flatMap(sequences(values, n - 1), (rest) => Arr.map(values, (v) => [v, ...rest]))

/** Every order of `items`. */
const permutations = <A>(items: ReadonlyArray<A>): ReadonlyArray<ReadonlyArray<A>> =>
  items.length <= 1 ? [items] : Arr.flatMap(items, (item, i) => Arr.map(permutations([...items.slice(0, i), ...items.slice(i + 1)]), (rest) => [item, ...rest]))

describe("no collector has the address: \"not found\" only when none was really down", () => {
  type Says = "miss" | "outOfArea" | "down"
  const municipalities = [x, y, z]

  /** One collector per municipality, saying `says` for 0000ZZ 2; with `takeover`, the first takes `x` over from the second. */
  const collectors = (says: ReadonlyArray<Says>, takeover: boolean) =>
    Effect.forEach(says, (answer, i) =>
      Effect.gen(function*() {
        const m = municipalities[i] ?? z
        const coverage: Collector.Coverage = takeover && i === 0
          ? { served: [x], excluded: [], starts: [{ municipality: x, firstDay: d("2027-01-01") }] }
          : takeover && i === 1
          ? { served: [x, y], excluded: [], handovers: [{ municipality: x, lastDay: d("2026-12-31"), to: "Nieuw" }] }
          : { served: [m], excluded: [] }
        const fake = yield* Testing.makeFake({ id: `c${i}`, name: `Collector ${i}`, entries: [], coverage })
        if (answer !== "miss") yield* fake.setDown(true, answer === "down" ? "network" : "outOfArea")
        return fake
      }))

  it.effect("for every order of collectors that miss, say out of area or are really down, without and with a takeover", () =>
    Effect.gen(function*() {
      yield* at("2027-01-01T10:00:00Z")
      let cases = 0
      for (const takeover of [false, true]) {
        for (const n of takeover ? [2, 3] : [1, 2, 3]) {
          for (const says of sequences<Says>(["miss", "outOfArea", "down"], n)) {
            const listed = yield* collectors(says, takeover)
            for (const order of permutations(listed)) {
              const [first, ...rest] = order
              if (first === undefined) continue
              const result = yield* resolved(yield* calendarOver(municipalities.slice(0, n), first, ...rest), 2)
              const label = `${takeover ? "takeover" : "plain"}: ${Arr.map(order, (c) => `${c.id}=${says[Number(c.id.slice(1))]}`).join(", ")}`
              assert.strictEqual(result._tag, "Failure", label)
              if (result._tag !== "Failure") continue
              const failure = result.failure
              const reason = failure._tag === "CollectorUnavailable" ? failure.reason : failure._tag
              if (says.includes("down")) assert.strictEqual(reason, "network", label)
              else if (takeover) assert.strictEqual(reason, "AddressNotFound", label)
              // Without a takeover, as before: an out-of-area answer outranks "not found".
              else assert.strictEqual(reason, says.includes("outOfArea") ? "outOfArea" : "AddressNotFound", label)
              cases++
            }
          }
        }
      }
      assert.strictEqual(cases, 183 + 180)
    }))

  it.effect("one collector alone, as before: a miss is not found, out of area and a real outage are outages", () =>
    Effect.gen(function*() {
      yield* at("2027-01-01T10:00:00Z")
      for (const [says, expected] of [["miss", "AddressNotFound"], ["outOfArea", "outOfArea"], ["down", "network"]] as const) {
        const [only] = yield* collectors([says], false)
        if (only === undefined) continue
        const result = yield* resolved(yield* calendarOver([x], only), 2)
        assert.strictEqual(result._tag === "Failure" ? (result.failure._tag === "CollectorUnavailable" ? result.failure.reason : result.failure._tag) : "found", expected)
      }
    }))
})
