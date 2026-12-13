/**
 * The Calendar over in-memory collectors, with "now" from TestClock.
 * The sample schedule (see src/Testing.ts):
 * GREY 2026-12-04, 2027-01-02 (holiday shift), 2027-01-29 …
 * GREEN 2026-12-07, 12-21, 2027-01-04 …   PAPER 2026-12-16, 2027-01-13 …
 * PACKAGES 2026-12-11, 2027-01-08 …        TREE 2027-01-09
 */
import { assert, describe, it } from "@effect/vitest"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { TestClock } from "effect/testing"
import * as Exit from "effect/Exit"
import {
  Address,
  Calendar,
  type Collector,
  Locator,
  Municipality,
  PickupType,
  PlainDate,
  ResponseCache,
  Testing
} from "../src/index.ts"

const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))

/** A Calendar over the given collectors, uncached, with `0000ZZ` in Testgemeente. */
const calendarOver = (...collectors: Arr.NonEmptyReadonlyArray<Collector.WasteCollector>) =>
  calendarWith(Testing.makeLocator(), ...collectors)

const calendarWith = (
  locator: Effect.Effect<Locator.Interface>,
  ...collectors: Arr.NonEmptyReadonlyArray<Collector.WasteCollector>
) =>
  Effect.flatMap(locator, (register) =>
    Effect.provide(
      Effect.service(Calendar.Calendar),
      Calendar.layerOf(...collectors).pipe(
        Layer.provide(ResponseCache.layerNone),
        Layer.provide(Layer.succeed(Locator.Locator, register))
      )
    ))

const home = Effect.gen(function*() {
  const fake = yield* Testing.makeFake()
  const calendar = yield* calendarOver(fake)
  return { fake, calendar, at: yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 }) }
})

const summary = (pickups: ReadonlyArray<{ date: string; type: PickupType.PickupType; daysFromToday: number }>) =>
  Arr.map(pickups, (p) => `${p.date} ${PickupType.key(p.type)} +${p.daysFromToday}`)

describe("Calendar.resolve", () => {
  it.effect("names the address and the collector that serves it", () =>
    Effect.gen(function*() {
      const { at } = yield* home
      assert.strictEqual(Address.format(at.address), "Teststraat 1, 0000ZZ Testdorp")
      assert.deepStrictEqual(at.collector, { id: "fake", name: "Fake Collector" })
    }))

  it.effect("picks one unit by letter and addition, and refuses to guess", () =>
    Effect.gen(function*() {
      const calendar = yield* calendarOver(yield* Testing.makeFake())
      const unit = yield* calendar.resolve({ postCode: "0000zz", houseNumber: "2", houseLetter: "a", addition: "2" })
      assert.strictEqual(unit.address.id, "1000000003")
      const only = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "B" })
      assert.strictEqual(only.address.id, "1000000004", "a single unit behind a letter needs no addition")
      const ambiguous = yield* Effect.flip(calendar.resolve({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "A" }))
      assert.strictEqual(ambiguous._tag, "AmbiguousAddress")
      assert.deepStrictEqual(
        ambiguous._tag === "AmbiguousAddress" ? ambiguous.candidates : [],
        ["2A-1", "2A-2"]
      )
    }))

  it.effect("never answers a letter with another household: 1C is not 1", () =>
    Effect.gen(function*() {
      const fake = yield* Testing.makeFake()
      const bare = yield* fake.findAddresses(Schema.decodeUnknownSync(Address.AddressQuery)({ postCode: "0000ZZ", houseNumber: "1" }))
      // An upstream that answers by number alone, ignoring the letter it was given.
      const calendar = yield* calendarOver({ ...fake, findAddresses: () => Effect.succeed(bare) })
      const error = yield* Effect.flip(calendar.resolve({ postCode: "0000ZZ", houseNumber: 1, houseLetter: "C" }))
      assert.strictEqual(error._tag, "AddressNotFound")
      const plain = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })
      assert.strictEqual(plain.address.houseLetter, null)
    }))

  it.effect.each([
    [{ postCode: "000ZZ", houseNumber: 1 }, "InvalidParameters"],
    [{ postCode: "0000ZZ", houseNumber: "1a" }, "InvalidParameters"],
    [{ postCode: "0000ZZ", houseNumber: 999 }, "AddressNotFound"]
  ] as const)("fails %o with %s", ([input, tag]) =>
    Effect.gen(function*() {
      const calendar = yield* calendarOver(yield* Testing.makeFake())
      assert.strictEqual((yield* Effect.flip(calendar.resolve(input)))._tag, tag)
    }))

  it.effect("says which address was not found, normalized", () =>
    Effect.gen(function*() {
      const calendar = yield* calendarOver(yield* Testing.makeFake())
      const error = yield* Effect.flip(calendar.resolve({ postCode: "0000 zz", houseNumber: 9, houseLetter: "c" }))
      assert.strictEqual(error._tag === "AddressNotFound" ? error.query : "", "0000ZZ 9C")
    }))
})

describe("Calendar routing by municipality", () => {
  const elsewhere = Municipality.make("9998", "Andergemeente")
  const excludedHere = Municipality.make("9997", "Pdfdorp")
  /** `0001ZZ 7` in Andergemeente, served by its own collector. */
  const other = Testing.makeFake({
    id: "elsewhere",
    name: "Elsewhere Afval",
    coverage: { served: [elsewhere], excluded: [{ municipality: excludedHere, reason: "the schedule is only a PDF" }] },
    entries: [{
      address: Address.Address.make({
        ...Arr.headNonEmpty(Testing.sampleEntries).address,
        id: Address.Address.fields.id.make("2000000001"),
        postCode: "0001ZZ",
        houseNumber: "7"
      }),
      schedules: [{ type: PickupType.Paper, dates: [PlainDate.PlainDate.make("2026-12-14")] }]
    }]
  })
  const register = Testing.makeLocator({
    "0000ZZ": [Testing.testMunicipality],
    "0001ZZ": [elsewhere],
    "0002ZZ": [excludedHere],
    "0003ZZ": [Municipality.make("9996", "Nergenshuizen")]
  })

  it.effect("sends an address only to the collector that serves its municipality", () =>
    Effect.gen(function*() {
      const first = yield* Testing.makeFake()
      const second = yield* other
      const calendar = yield* calendarWith(register, first, second)
      const one = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })
      assert.strictEqual(one.collector.id, "fake")
      const seven = yield* calendar.resolve({ postCode: "0001ZZ", houseNumber: 7 })
      assert.strictEqual(seven.collector.name, "Elsewhere Afval")
      const types = yield* calendar.on(seven, PlainDate.PlainDate.make("2026-12-14"))
      assert.deepStrictEqual(Arr.map(types, PickupType.key), ["PAPER"])
      assert.deepStrictEqual(yield* first.calls, { findAddresses: 1, schedules: 0 }, "never asked about 0001ZZ")
      assert.deepStrictEqual(yield* second.calls, { findAddresses: 1, schedules: 1 }, "never asked about 0000ZZ")
    }))

  it.effect("does not try another collector when the right one is down", () =>
    Effect.gen(function*() {
      const first = yield* Testing.makeFake()
      const second = yield* other
      yield* first.setDown(true)
      const calendar = yield* calendarWith(register, first, second)
      const error = yield* Effect.flip(calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 }))
      assert.strictEqual(error._tag, "CollectorUnavailable")
      assert.strictEqual((yield* second.calls).findAddresses, 0)
    }))

  it.effect("an unknown postcode is not found, and no collector hears of it", () =>
    Effect.gen(function*() {
      const first = yield* Testing.makeFake()
      const calendar = yield* calendarWith(register, first, yield* other)
      const error = yield* Effect.flip(calendar.resolve({ postCode: "0009ZZ", houseNumber: 1 }))
      assert.strictEqual(error._tag, "AddressNotFound")
      assert.strictEqual((yield* first.calls).findAddresses, 0)
    }))

  it.effect("a municipality nobody serves is NotCovered, and no collector hears of it", () =>
    Effect.gen(function*() {
      const first = yield* Testing.makeFake()
      const second = yield* other
      const calendar = yield* calendarWith(register, first, second)
      const error = yield* Effect.flip(calendar.resolve({ postCode: "0003ZZ", houseNumber: 1 }))
      assert.strictEqual(error._tag, "NotCovered")
      assert.strictEqual(error._tag === "NotCovered" ? error.municipality : "", "Nergenshuizen")
      assert.deepStrictEqual([(yield* first.calls).findAddresses, (yield* second.calls).findAddresses], [0, 0])
    }))

  it.effect("an excluded municipality says who collects there and why it is left out", () =>
    Effect.gen(function*() {
      const second = yield* other
      const calendar = yield* calendarWith(register, yield* Testing.makeFake(), second)
      const error = yield* Effect.flip(calendar.resolve({ postCode: "0002ZZ", houseNumber: 1 }))
      assert.deepStrictEqual(
        error._tag === "NotCovered" ? [error.municipality, error.collector, error.reason] : [],
        ["Pdfdorp", "Elsewhere Afval", "the schedule is only a PDF"]
      )
      assert.strictEqual((yield* second.calls).findAddresses, 0)
    }))

  it.effect("when the register is down, no collector is asked", () =>
    Effect.gen(function*() {
      const locator = yield* register
      yield* locator.setDown(true)
      const first = yield* Testing.makeFake()
      const calendar = yield* calendarWith(Effect.succeed(locator), first, yield* other)
      const error = yield* Effect.flip(calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 }))
      assert.strictEqual(error._tag, "LocatorUnavailable")
      assert.strictEqual((yield* first.calls).findAddresses, 0)
    }))

  it.effect("refuses to build when two collectors claim one municipality", () =>
    Effect.gen(function*() {
      const exit = yield* Effect.exit(calendarOver(yield* Testing.makeFake(), yield* Testing.makeFake({ id: "twin" })))
      assert.isTrue(Exit.hasDies(exit))
    }))

  it.effect("refuses an address from a collector it does not have, instead of asking another", () =>
    Effect.gen(function*() {
      const fake = yield* Testing.makeFake()
      const calendar = yield* calendarOver(fake)
      const home = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })
      const error = yield* Effect.flip(calendar.upcoming({ ...home, collector: { id: "gone", name: "Gone" } }, { days: 7 }))
      assert.strictEqual(error._tag, "InvalidParameters")
      assert.strictEqual((yield* fake.calls).schedules, 0)
    }))
})

describe("Calendar.pickups", () => {
  it.effect("refuses a range longer than two years, so no question becomes an unbounded upstream fetch", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const { calendar, at: located } = yield* home
      const from = PlainDate.PlainDate.make("2026-12-10")
      const error = yield* Effect.flip(calendar.pickups(located, { from, to: PlainDate.addDays(from, 732) }))
      assert.strictEqual(error._tag, "InvalidParameters")
      yield* calendar.pickups(located, { from, to: PlainDate.addDays(from, 731) })
    }))
})

describe("Calendar.knownUntil", () => {
  it.effect("is the last published pickup within a year, and none for an address without kerbside pickups", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const flat = Address.Address.make({
        ...Arr.headNonEmpty(Testing.sampleEntries).address,
        id: Address.Address.fields.id.make("3000000001"),
        houseNumber: "50"
      })
      const fake = yield* Testing.makeFake({ entries: [...Testing.sampleEntries, { address: flat, schedules: [] }] })
      const calendar = yield* calendarOver(fake)
      const house = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })
      const last = yield* calendar.knownUntil(house)
      const all = yield* calendar.upcoming(house, { days: Calendar.MAX_RANGE_DAYS })
      assert.deepStrictEqual(last, Option.some(Arr.lastNonEmpty(Arr.isReadonlyArrayNonEmpty(all) ? all : assert.fail("no pickups")).date))
      const flatAt = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 50 })
      assert.deepStrictEqual(yield* calendar.knownUntil(flatAt), Option.none())
    }))
})

describe("Calendar handovers", () => {
  const handingOver = (lastDay: string, municipality = Testing.testMunicipality) =>
    Testing.makeFake({
      coverage: {
        served: [Testing.testMunicipality],
        excluded: [],
        handovers: [{ municipality, lastDay: PlainDate.PlainDate.make(lastDay), to: "Next collector" }]
      }
    })

  it.effect("never shows the old collector's pickups after its last day, and the calendar ends there", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const calendar = yield* calendarOver(yield* handingOver("2027-01-05"))
      const house = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })
      assert.deepStrictEqual(house.municipality, Testing.testMunicipality)
      const all = yield* calendar.upcoming(house, { days: 90 })
      assert.isTrue(Arr.isReadonlyArrayNonEmpty(all))
      assert.isTrue(Arr.every(all, (p) => p.date <= "2027-01-05"))
      assert.deepStrictEqual(yield* calendar.knownUntil(house), Option.some(PlainDate.PlainDate.make("2027-01-04")))
      assert.deepStrictEqual(yield* calendar.on(house, PlainDate.PlainDate.make("2027-01-08")), [])
      // A range wholly after the handover asks the collector nothing and finds nothing.
      assert.deepStrictEqual(
        yield* calendar.pickups(house, { from: PlainDate.PlainDate.make("2027-02-01"), to: PlainDate.PlainDate.make("2027-03-01") }),
        []
      )
    }))

  it.effect("after the last day, says who collects now instead of showing an empty calendar", () =>
    Effect.gen(function*() {
      yield* at("2027-01-06T08:00:00Z")
      const calendar = yield* calendarOver(yield* handingOver("2027-01-05"))
      const error = yield* Effect.flip(calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 }))
      assert.strictEqual(error._tag, "NotCovered")
      if (error._tag === "NotCovered") {
        assert.strictEqual(error.collector, "Next collector")
        assert.include(error.reason ?? "", "until 2027-01-05")
      }
    }))

  it.effect("still answers on the last day itself", () =>
    Effect.gen(function*() {
      yield* at("2027-01-05T20:00:00Z")
      const calendar = yield* calendarOver(yield* handingOver("2027-01-05"))
      const house = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })
      assert.deepStrictEqual(yield* calendar.on(house, PlainDate.PlainDate.make("2027-01-04")), [PickupType.Green])
    }))

  it.effect("refuses a handover of a municipality the collector does not serve", () =>
    Effect.gen(function*() {
      const exit = yield* Effect.exit(calendarOver(yield* handingOver("2027-01-05", Municipality.make("9998", "Elders"))))
      assert.isTrue(Exit.isFailure(exit))
    }))
})

describe("Calendar questions", () => {
  it.effect("upcoming lists the next two weeks from today in Amsterdam", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const { calendar, at: home_ } = yield* home
      const pickups = yield* calendar.upcoming(home_, { days: 14 })
      assert.deepStrictEqual(summary(pickups), ["2026-12-11 PACKAGES +1", "2026-12-16 PAPER +6", "2026-12-21 GREEN +11"])
    }))

  it.effect("counts days from the Amsterdam date, not the UTC date, just after midnight", () =>
    Effect.gen(function*() {
      // 23:30 UTC on the 10th is 00:30 on the 11th in Amsterdam.
      yield* at("2026-12-10T23:30:00Z")
      const { calendar, at: home_ } = yield* home
      assert.deepStrictEqual(summary(yield* calendar.upcoming(home_, { days: 0 })), ["2026-12-11 PACKAGES +0"])
    }))

  it.effect("filters by type", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const { calendar, at: home_ } = yield* home
      const pickups = yield* calendar.upcoming(home_, { days: 40, types: [PickupType.Grey, PickupType.Tree] })
      assert.deepStrictEqual(summary(pickups), ["2027-01-02 GREY +23", "2027-01-09 TREE +30"])
    }))

  it.effect.each([-1, 1.5, 367])("rejects a window of %s days", (days) =>
    Effect.gen(function*() {
      const { calendar, at: home_ } = yield* home
      assert.strictEqual((yield* Effect.flip(calendar.upcoming(home_, { days })))._tag, "InvalidParameters")
    }))

  it.effect("rejects a range that ends before it starts", () =>
    Effect.gen(function*() {
      const { calendar, at: home_ } = yield* home
      const error = yield* Effect.flip(calendar.pickups(home_, {
        from: PlainDate.PlainDate.make("2027-01-02"),
        to: PlainDate.PlainDate.make("2027-01-01")
      }))
      assert.strictEqual(error._tag, "InvalidParameters")
    }))

  it.effect("on returns every type on a day, including holiday shifts", () =>
    Effect.gen(function*() {
      const { calendar, at: home_ } = yield* home
      const on = (date: string) => Effect.map(calendar.on(home_, PlainDate.PlainDate.make(date)), Arr.map(PickupType.key))
      assert.deepStrictEqual(yield* on("2027-01-02"), ["GREY"])
      assert.deepStrictEqual(yield* on("2027-01-01"), [])
      assert.deepStrictEqual(yield* on("2027-01-08"), ["PACKAGES"])
    }))

  it.effect("groups same-day types, in a stable order", () =>
    Effect.gen(function*() {
      const fake = yield* Testing.makeFake({
        entries: [{
          address: Arr.headNonEmpty(Testing.sampleEntries).address,
          schedules: [
            { type: PickupType.Packages, dates: [PlainDate.PlainDate.make("2026-12-11")] },
            { type: PickupType.Grey, dates: [PlainDate.PlainDate.make("2026-12-11")] }
          ]
        }]
      })
      const calendar = yield* calendarOver(fake)
      const located = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })
      const types = yield* calendar.on(located, PlainDate.PlainDate.make("2026-12-11"))
      assert.deepStrictEqual(Arr.map(types, PickupType.key), ["GREY", "PACKAGES"])
    }))

  it.effect("next finds the next of a type, or of any type", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const { calendar, at: home_ } = yield* home
      const grey = yield* calendar.next(home_, PickupType.Grey)
      assert.deepStrictEqual(Option.map(grey, (p) => `${p.date} +${p.daysFromToday}`), Option.some("2027-01-02 +23"))
      const any = yield* calendar.next(home_)
      assert.deepStrictEqual(Option.map(any, (p) => PickupType.key(p.type)), Option.some("PACKAGES"))
      assert.isTrue(Option.isNone(yield* calendar.next(home_, PickupType.fromText("TEXTILE"))))
    }))

  it.effect("today's pickup counts as next until the day is over", () =>
    Effect.gen(function*() {
      yield* at("2026-12-11T21:00:00Z") // 22:00 on the 11th in Amsterdam
      const { calendar, at: home_ } = yield* home
      const next = yield* calendar.next(home_, PickupType.Packages)
      assert.deepStrictEqual(Option.map(next, (p) => `${p.date} +${p.daysFromToday}`), Option.some("2026-12-11 +0"))
    }))

  it.effect("passes an outage through as CollectorUnavailable", () =>
    Effect.gen(function*() {
      const { calendar, fake, at: home_ } = yield* home
      yield* fake.setDown(true)
      const error = yield* Effect.flip(calendar.upcoming(home_, { days: 7 }))
      assert.strictEqual(error._tag, "CollectorUnavailable")
      assert.strictEqual(error._tag === "CollectorUnavailable" ? error.collector : "", "Fake Collector")
    }))
})
