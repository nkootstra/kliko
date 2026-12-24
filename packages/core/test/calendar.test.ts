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
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import { TestClock } from "effect/testing"
import * as Cause from "effect/Cause"
import * as Exit from "effect/Exit"
import {
  Address,
  Calendar,
  Collector,
  CollectorUnavailable,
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

  it.effect.prop(
    "takes a range of at most two years, and no question asks a collector for more, across a switch too",
    {
      from: Schema.Int.check(Schema.isBetween({ minimum: -400, maximum: 400 })),
      length: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3000 })),
      // Half the lengths sit within three days of the limit, so both sides of it come up every run.
      atEdge: Schema.Boolean,
      edge: Schema.Int.check(Schema.isBetween({ minimum: -3, maximum: 3 }))
    },
    ({ atEdge, edge, from, length }) =>
      Effect.gen(function*() {
        yield* at("2027-01-01T10:00:00Z")
        const muni = Testing.testMunicipality
        const spans = yield* Ref.make<ReadonlyArray<number>>([])
        const recording = (fake: Collector.WasteCollector): Collector.WasteCollector => ({
          ...fake,
          schedules: (query) => Effect.andThen(Ref.update(spans, (s) => [...s, PlainDate.daysBetween(query.from, query.to)]), fake.schedules(query))
        })
        const before = yield* Testing.makeFake({
          id: "old",
          coverage: { served: [muni], excluded: [], handovers: [{ municipality: muni, lastDay: PlainDate.PlainDate.make("2027-01-03"), to: "Nieuw" }] }
        })
        const after = yield* Testing.makeFake({
          id: "new",
          coverage: { served: [muni], excluded: [], starts: [{ municipality: muni, firstDay: PlainDate.PlainDate.make("2027-01-04") }] }
        })
        const calendar = yield* calendarOver(recording(before), recording(after))
        const house = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })
        const today = PlainDate.PlainDate.make("2027-01-01")
        const days = atEdge ? Calendar.MAX_PICKUPS_RANGE_DAYS + edge : length
        const range = { from: PlainDate.addDays(today, from), to: PlainDate.addDays(today, from + days) }
        const tooLong = days > Calendar.MAX_PICKUPS_RANGE_DAYS
        for (const exit of [yield* Effect.exit(Effect.asVoid(calendar.pickups(house, range))), yield* Effect.exit(Effect.asVoid(calendar.answer(house, range)))]) {
          if (tooLong) assert.strictEqual(Exit.isFailure(exit) ? Option.getOrUndefined(Exit.findErrorOption(exit))?._tag : "succeeded", "InvalidParameters")
          else assert.isTrue(Exit.isSuccess(exit), `a range of ${days} days is answered`)
        }
        yield* calendar.knownUntil(house, range)
        yield* calendar.unresolved(house, range)
        yield* calendar.upcoming(house, { days: Math.min(days, Calendar.MAX_RANGE_DAYS) })
        yield* calendar.next(house)
        yield* calendar.answerNext(house)
        yield* calendar.on(house, range.from)
        const asked = yield* Ref.get(spans)
        assert.isAbove(asked.length, 0)
        for (const span of asked) assert.isAtMost(span, Calendar.MAX_PICKUPS_RANGE_DAYS, "one schedules question")
      })
  )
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
      // The collector publishes past its last day: its calendar is known through that day, no further.
      assert.deepStrictEqual(yield* calendar.knownUntil(house), Option.some(PlainDate.PlainDate.make("2027-01-05")))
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

/** The days of a range the calendar has no data for. */
const gapsIn = (calendar: Calendar.Calendar["Service"], at: Calendar.Located, range: Calendar.DateRange) =>
  Effect.map(calendar.answer(at, range), (answer) => answer.gaps)

describe("Calendar switches", () => {
  const d = (date: string) => PlainDate.PlainDate.make(date)
  const muni = Testing.testMunicipality
  // The old collector's calendar runs on past the switch; the new one's (paper every Monday) starts before it.
  const newSchedules = [{ type: PickupType.Paper, dates: Testing.every("2026-12-07", 7, "2027-06-28") }]
  const newEntries = Arr.map(Testing.sampleEntries, (entry) => ({ ...entry, schedules: newSchedules }))
  const old = (lastDay = "2027-01-03", extra: Partial<Collector.Coverage> = {}) =>
    Testing.makeFake({
      id: "old",
      name: "Old Collector",
      coverage: { served: [muni], excluded: [], handovers: [{ municipality: muni, lastDay: d(lastDay), to: "Nieuw" }], ...extra }
    })
  const fresh = (firstDay = "2027-01-04", extra: Partial<Collector.Coverage> = {}) =>
    Testing.makeFake({
      id: "new",
      name: "New Collector",
      entries: newEntries,
      coverage: { served: [muni], excluded: [], starts: [{ municipality: muni, firstDay: d(firstDay) }], ...extra }
    })
  const switching = Effect.gen(function*() {
    const before = yield* old()
    const after = yield* fresh()
    // The new collector is registered first, so only its window keeps it from answering early.
    return { before, after, calendar: yield* calendarOver(after, before) }
  })
  const home_ = { postCode: "0000ZZ", houseNumber: 1 }
  const refusal = (exit: Exit.Exit<unknown, unknown>) =>
    Exit.isFailure(exit) ? Cause.pretty(exit.cause) : assert.fail("the calendar started")

  describe("a past day before a first day names the collector that handed over (handedOverBy)", () => {
    const other = Municipality.make("9998", "Andergemeente")
    const handedOverByOf = (calendar: Calendar.Calendar["Service"]) =>
      Effect.gen(function*() {
        const house = yield* calendar.resolve(home_)
        assert.strictEqual(house.collector.id, "new")
        const gaps = yield* gapsIn(calendar, house, { from: d("2027-01-01"), to: d("2027-01-03") })
        return Arr.map(Arr.filter(gaps, Calendar.Gap.$is("BeforeStart")), (g) => g.handedOverBy)
      })

    it.effect("the exact day before: the collector, and that only the calendar moved", () =>
      Effect.gen(function*() {
        yield* at("2027-01-10T10:00:00Z")
        const before = yield* Testing.makeFake({
          id: "old",
          name: "Old Calendar",
          coverage: { served: [muni], excluded: [], handovers: [{ municipality: muni, lastDay: d("2027-01-03"), to: "Nieuw", sameCollector: true }] }
        })
        const calendar = yield* calendarOver(yield* fresh(), before)
        assert.deepStrictEqual(yield* handedOverByOf(calendar), [{ collector: "Old Calendar", sameCollector: true }])
      }))

    it.effect("not the starting collector's own later handover of the municipality", () =>
      Effect.gen(function*() {
        yield* at("2027-01-10T10:00:00Z")
        // It starts on 4 January with no collector before it in Kliko, and hands over later: never "handed over by itself".
        const starting = yield* fresh("2027-01-04", {
          handovers: [{ municipality: muni, lastDay: d("2027-06-30"), to: "Later", sameCollector: true }]
        })
        assert.deepStrictEqual(yield* handedOverByOf(yield* calendarOver(starting)), [undefined])
      }))

    it.effect("not a handover of another municipality on the same day", () =>
      Effect.gen(function*() {
        yield* at("2027-01-10T10:00:00Z")
        const elsewhere = yield* Testing.makeFake({
          id: "elsewhere",
          name: "Elsewhere Collector",
          coverage: { served: [other], excluded: [], handovers: [{ municipality: other, lastDay: d("2027-01-03"), to: "Nieuw", sameCollector: true }] }
        })
        assert.deepStrictEqual(yield* handedOverByOf(yield* calendarOver(yield* fresh(), elsewhere)), [undefined])
      }))
  })

  it.effect("before the switch, each day comes from the collector whose window holds it", () =>
    Effect.gen(function*() {
      yield* at("2027-01-03T20:00:00Z")
      const { after, calendar } = yield* switching
      const house = yield* calendar.resolve(home_)
      assert.strictEqual(house.collector.id, "old")
      assert.deepStrictEqual(house.handover, Calendar.UpcomingHandover.Switches({ lastDay: d("2027-01-03"), id: "new", to: "New Collector" }))
      // A question inside the old window never reaches the next collector.
      const inside = { from: d("2027-01-01"), to: d("2027-01-03") }
      assert.deepStrictEqual(yield* calendar.on(house, d("2027-01-02")), [PickupType.Grey])
      assert.deepStrictEqual(yield* calendar.pickups(house, inside).pipe(Effect.map(Arr.map((p) => p.date))), ["2027-01-02"])
      assert.deepStrictEqual(yield* gapsIn(calendar, house, inside), [])
      assert.deepStrictEqual(yield* calendar.knownUntil(house, inside), Option.some(d("2027-01-03")))
      assert.deepStrictEqual(yield* calendar.knownUntil(house), Option.some(d("2027-01-03")))
      assert.deepStrictEqual(yield* calendar.unresolved(house, inside), [])
      assert.deepStrictEqual(yield* after.calls, { findAddresses: 0, schedules: 0 }, "the next collector is not asked inside the old window")
      // The switch day is the new collector's: its paper, never the old collector's green round.
      assert.deepStrictEqual(yield* calendar.on(house, d("2027-01-04")), [PickupType.Paper])
      // The last evening: tomorrow's collection is the new collector's.
      assert.deepStrictEqual(summary(yield* calendar.upcoming(house, { days: 1 })), ["2027-01-04 PAPER +1"])
      // A range across the switch is stitched: the old days through the 3rd, the new ones from the 4th.
      assert.deepStrictEqual(
        summary(yield* calendar.pickups(house, { from: d("2026-12-28"), to: d("2027-01-11") }).pipe(
          Effect.map(Arr.map((p) => ({ ...p, daysFromToday: 0 })))
        )),
        ["2027-01-02 GREY +0", "2027-01-04 PAPER +0", "2027-01-11 PAPER +0"]
      )
      assert.deepStrictEqual(yield* gapsIn(calendar, house, { from: d("2027-01-01"), to: d("2027-02-01") }), [])
      // Known as far as the next collector publishes, once a question reaches its days.
      assert.deepStrictEqual(yield* calendar.knownUntil(house, { from: d("2027-01-03"), to: d("2027-01-04") }), Option.some(d("2027-06-28")))
    }))

  it.effect("the next pickup asks the next collector only when the old one has none before the switch", () =>
    Effect.gen(function*() {
      yield* at("2027-01-01T10:00:00Z")
      const { after, calendar } = yield* switching
      const house = yield* calendar.resolve(home_)
      const dateOf = (found: Option.Option<{ readonly date: PlainDate.PlainDate }>) => Option.map(found, (p) => p.date)
      assert.deepStrictEqual(dateOf(yield* calendar.next(house)), Option.some(d("2027-01-02")))
      assert.deepStrictEqual(yield* after.calls, { findAddresses: 0, schedules: 0 })
      assert.deepStrictEqual(dateOf(yield* calendar.next(house, PickupType.Paper)), Option.some(d("2027-01-04")))
    }))

  it.effect("before the switch, an address the next collector does not know keeps the old days and reports the rest", () =>
    Effect.gen(function*() {
      yield* at("2027-01-03T20:00:00Z")
      const before = yield* old()
      const after = yield* Testing.makeFake({
        id: "new",
        name: "New Collector",
        entries: [{ address: Testing.testAddress("2000000009", "9", null, null), schedules: newSchedules }],
        coverage: { served: [muni], excluded: [], starts: [{ municipality: muni, firstDay: d("2027-01-04") }] }
      })
      const calendar = yield* calendarOver(after, before)
      const house = yield* calendar.resolve(home_)
      assert.deepStrictEqual(yield* calendar.on(house, d("2027-01-04")), [])
      assert.deepStrictEqual(
        yield* gapsIn(calendar, house, { from: d("2027-01-01"), to: d("2027-01-10") }),
        [Calendar.Gap.NotFoundAtNext({ days: { from: d("2027-01-04"), to: d("2027-01-10") }, lastDay: d("2027-01-03"), next: "New Collector" })]
      )
      assert.deepStrictEqual(yield* calendar.knownUntil(house), Option.some(d("2027-01-03")))
      // An outage at the next collector is an outage, never "no pickups".
      yield* after.setDown(true)
      const down = yield* Effect.flip(calendar.on(house, d("2027-01-04")))
      assert.strictEqual(down._tag, "CollectorUnavailable")
    }))

  it.effect("the next collector's days stop at its own last day, and the days after are a gap naming who collects then", () =>
    Effect.gen(function*() {
      yield* at("2027-01-01T10:00:00Z")
      // The new collector also hands over, on 31 March, to a collector outside Kliko; it publishes Mondays into June.
      const after = yield* fresh("2027-01-04", { handovers: [{ municipality: muni, lastDay: d("2027-03-31"), to: "Later" }] })
      const calendar = yield* calendarOver(after, yield* old())
      const house = yield* calendar.resolve(home_)
      assert.strictEqual(house.collector.id, "old")
      const answer = yield* calendar.answer(house, { from: d("2027-01-01"), to: d("2027-06-30") })
      assert.deepStrictEqual(Arr.last(answer.pickups).pipe(Option.map((p) => p.date)), Option.some(d("2027-03-29")))
      assert.deepStrictEqual(answer.gaps, [
        Calendar.Gap.AfterLastDay({ days: { from: d("2027-04-01"), to: d("2027-06-30") }, lastDay: d("2027-03-31"), next: "Later" })
      ])
      // Known through its last day, never through days it does not collect.
      assert.deepStrictEqual(answer.knownUntil, Option.some(d("2027-03-31")))
      assert.deepStrictEqual(yield* calendar.on(house, d("2027-04-05")), [])
      assert.deepStrictEqual(
        Arr.map(yield* calendar.pickups(house, { from: d("2027-03-20"), to: d("2027-04-20") }), (p) => p.date),
        ["2027-03-22", "2027-03-29"]
      )
      // A question wholly after its last day never reaches it.
      const asked = yield* after.calls
      assert.deepStrictEqual(yield* gapsIn(calendar, house, { from: d("2027-04-01"), to: d("2027-04-30") }), [
        Calendar.Gap.AfterLastDay({ days: { from: d("2027-04-01"), to: d("2027-04-30") }, lastDay: d("2027-03-31"), next: "Later" })
      ])
      assert.deepStrictEqual((yield* after.calls).findAddresses, asked.findAddresses)
    }))

  it.effect("before both sides of a switch start, the earlier collector answers, and the later one never hears of the address", () =>
    Effect.gen(function*() {
      yield* at("2027-01-15T10:00:00Z")
      // The old collector starts on 1 February and hands over on 31 March; the new one starts on 1 April and is registered first.
      const starting = () => old("2027-03-31", { starts: [{ municipality: muni, firstDay: d("2027-02-01") }] })
      const after = yield* fresh("2027-04-01")
      const calendar = yield* calendarOver(after, yield* starting())
      const house = yield* calendar.resolve(home_)
      assert.strictEqual(house.collector.id, "old")
      assert.deepStrictEqual(house.start, { firstDay: d("2027-02-01") })
      assert.deepStrictEqual(house.handover, Calendar.UpcomingHandover.Switches({ lastDay: d("2027-03-31"), id: "new", to: "New Collector" }))
      assert.strictEqual((yield* after.calls).findAddresses, 0, "the later collector is not asked before a question reaches its days")
      const answer = yield* calendar.answer(house, { from: d("2027-01-15"), to: d("2027-05-31") })
      assert.deepStrictEqual(answer.gaps, [
        Calendar.Gap.BeforeStart({ days: { from: d("2027-01-15"), to: d("2027-01-31") }, firstDay: d("2027-02-01"), collector: "Old Collector" })
      ])
      const dates = Arr.map(answer.pickups, (p) => p.date)
      assert.isTrue(Arr.some(dates, (date) => date >= "2027-02-01" && date <= "2027-03-31"), "the old collector's own days")
      assert.isTrue(Arr.every(dates, (date) => date >= "2027-02-01"))
      assert.deepStrictEqual(yield* calendar.on(house, d("2027-04-05")), [PickupType.Paper])

      // The earlier collector misses the address or is down: never the later one in its place.
      const missing = yield* Testing.makeFake({
        id: "old",
        name: "Old Collector",
        entries: [{ address: Testing.testAddress("2000000009", "9", null, null), schedules: [] }],
        coverage: { served: [muni], excluded: [], starts: [{ municipality: muni, firstDay: d("2027-02-01") }], handovers: [{ municipality: muni, lastDay: d("2027-03-31"), to: "Nieuw" }] }
      })
      const unknownAfter = yield* fresh("2027-04-01")
      assert.strictEqual((yield* Effect.flip((yield* calendarOver(unknownAfter, missing)).resolve(home_)))._tag, "AddressNotFound")
      const down = yield* starting()
      yield* down.setDown(true)
      const downAfter = yield* fresh("2027-04-01")
      const error = yield* Effect.flip((yield* calendarOver(downAfter, down)).resolve(home_))
      assert.deepStrictEqual(error._tag === "NotCovered" ? error.starts : error._tag, { firstDay: d("2027-02-01") })
      assert.deepStrictEqual([(yield* unknownAfter.calls).findAddresses, (yield* downAfter.calls).findAddresses], [0, 0])
    }))

  it.effect("on the switch day (just after midnight in Amsterdam) only the new collector answers, from that day", () =>
    Effect.gen(function*() {
      // 23:30 UTC on the 3rd is 00:30 on the 4th in Amsterdam.
      yield* at("2027-01-03T23:30:00Z")
      const { before, calendar } = yield* switching
      const house = yield* calendar.resolve(home_)
      assert.strictEqual(house.collector.id, "new")
      assert.isUndefined(house.handover)
      assert.deepStrictEqual(yield* calendar.on(house, d("2027-01-04")), [PickupType.Paper])
      // No merge: the old collector's days are gone, and the new one's before its first day never shown.
      assert.deepStrictEqual(
        Arr.map(yield* calendar.pickups(house, { from: d("2026-12-01"), to: d("2027-01-12") }), (p) => p.date),
        ["2027-01-04", "2027-01-11"]
      )
      assert.deepStrictEqual(yield* calendar.on(house, d("2026-12-28")), [])
      assert.strictEqual((yield* before.calls).findAddresses, 0, "the old collector is never asked after its last day")
    }))

  it.effect("after the switch the new collector keeps answering, never with days before its first", () =>
    Effect.gen(function*() {
      yield* at("2027-02-01T10:00:00Z")
      const { calendar } = yield* switching
      const house = yield* calendar.resolve(home_)
      assert.strictEqual(house.collector.id, "new")
      const range = yield* calendar.pickups(house, { from: d("2026-12-01"), to: d("2027-02-01") })
      assert.strictEqual(Arr.head(range).pipe(Option.map((p) => p.date), Option.getOrNull), "2027-01-04")
      assert.deepStrictEqual(yield* calendar.knownUntil(house), Option.some(d("2027-06-28")))
    }))

  it.effect("a range wholly before the first day asks the new collector nothing", () =>
    Effect.gen(function*() {
      yield* at("2027-02-01T10:00:00Z")
      const { after, calendar } = yield* switching
      const house = yield* calendar.resolve(home_)
      const asked = (yield* after.calls).schedules
      assert.deepStrictEqual(yield* calendar.pickups(house, { from: d("2026-12-01"), to: d("2027-01-03") }), [])
      assert.strictEqual((yield* after.calls).schedules, asked)
    }))

  it.effect("one question asks the next collector once, and degrades when it is down", () =>
    Effect.gen(function*() {
      yield* at("2027-01-03T20:00:00Z")
      const { after, calendar } = yield* switching
      const house = yield* calendar.resolve(home_)
      const across = { from: d("2027-01-01"), to: d("2027-01-11") }
      const answer = yield* calendar.answer(house, across)
      assert.deepStrictEqual(Arr.map(answer.pickups, (p) => p.date), ["2027-01-02", "2027-01-04", "2027-01-11"])
      assert.deepStrictEqual(answer.knownUntil, Option.some(d("2027-06-28")))
      assert.strictEqual((yield* after.calls).findAddresses, 1, "pickups, gaps, knownUntil and unresolved share one lookup")
      // Down: the old collector's days still come, and the next one's are an Unavailable gap, not "no pickups".
      yield* after.setDown(true)
      const degraded = yield* calendar.answer(house, across)
      assert.deepStrictEqual(Arr.map(degraded.pickups, (p) => p.date), ["2027-01-02"])
      assert.deepStrictEqual(
        Arr.map(degraded.gaps, (g) => [g._tag, g.days.from, g.days.to]),
        [["Unavailable", "2027-01-04", "2027-01-11"]]
      )
      assert.deepStrictEqual(degraded.knownUntil, Option.some(d("2027-01-03")))
      // The strict questions still fail: a missing day is never read as "no pickups".
      assert.strictEqual((yield* Effect.flip(calendar.on(house, d("2027-01-04"))))._tag, "CollectorUnavailable")
    }))

  it.effect("the next collector finds the address but its calendar is down: an Unavailable gap, the rest answered", () =>
    Effect.gen(function*() {
      yield* at("2027-01-03T20:00:00Z")
      const after = yield* fresh()
      const failing: Collector.WasteCollector = {
        ...after,
        schedules: () => Effect.fail(new CollectorUnavailable({ collector: "New Collector", transient: true, reason: "network", detail: "test" }))
      }
      const calendar = yield* calendarOver(failing, yield* old())
      const house = yield* calendar.resolve(home_)
      const answer = yield* calendar.answer(house, { from: d("2027-01-01"), to: d("2027-01-11") })
      assert.deepStrictEqual(Arr.map(answer.pickups, (p) => p.date), ["2027-01-02"])
      assert.deepStrictEqual(Arr.map(answer.gaps, (g) => g._tag), ["Unavailable"])
      assert.deepStrictEqual(answer.knownUntil, Option.some(d("2027-01-03")))
    }))

  it.effect("the next pickup asks the next collector only when the old one has none, once", () =>
    Effect.gen(function*() {
      yield* at("2027-01-01T10:00:00Z")
      const { after, calendar } = yield* switching
      const house = yield* calendar.resolve(home_)
      const soon = yield* calendar.answerNext(house)
      assert.deepStrictEqual(Option.map(soon.next, (p) => p.date), Option.some(d("2027-01-02")))
      assert.deepStrictEqual(soon.answer.range, { from: d("2027-01-01"), to: d("2027-01-02") })
      assert.deepStrictEqual(yield* after.calls, { findAddresses: 0, schedules: 0 })
      const paper = yield* calendar.answerNext(house, PickupType.Paper)
      assert.deepStrictEqual(Option.map(paper.next, (p) => p.date), Option.some(d("2027-01-04")))
      assert.strictEqual((yield* after.calls).findAddresses, 1)
      yield* after.setDown(true)
      const down = yield* calendar.answerNext(house, PickupType.Paper)
      assert.isTrue(Option.isNone(down.next))
      assert.isTrue(Arr.some(down.answer.gaps, Calendar.Gap.$is("Unavailable")), "no next pickup without the marker")
    }))

  it.effect("a collector that starts later and is down: the days before stay a gap, its own days an Unavailable one", () =>
    Effect.gen(function*() {
      yield* at("2026-12-31T22:00:00Z")
      const fake = yield* fresh("2027-01-04")
      const calendar = yield* calendarOver(fake)
      const house = yield* calendar.resolve(home_)
      yield* fake.setDown(true)
      const answer = yield* calendar.answer(house, { from: d("2027-01-01"), to: d("2027-01-10") })
      assert.deepStrictEqual(Arr.map(answer.gaps, (g) => g._tag), ["BeforeStart", "Unavailable"])
      assert.deepStrictEqual(answer.pickups, [])
      // Known through the day before its first: never "nothing published" because it is down.
      assert.deepStrictEqual(answer.knownUntil, Option.some(d("2027-01-03")))
      // Down when the address is looked up: not covered yet, keeping the day, never an outage for days not its own.
      const error = yield* Effect.flip(calendar.resolve(home_))
      assert.strictEqual(error._tag, "NotCovered")
      if (error._tag === "NotCovered") {
        assert.deepStrictEqual(error.starts, { firstDay: d("2027-01-04") })
        assert.strictEqual(error.reason, "New Collector's calendar cannot be reached right now")
        assert.isTrue(error.transient)
      }
    }))

  it.effect("a collector that starts later and fails for good at the lookup: not covered yet, never a short outage", () =>
    Effect.gen(function*() {
      yield* at("2026-12-31T22:00:00Z")
      const fake = yield* fresh("2027-01-04")
      const lasting: Collector.WasteCollector = {
        ...fake,
        findAddresses: () => Effect.fail(new CollectorUnavailable({ collector: fake.name, transient: false, reason: "unreadable", detail: "unreadable" }))
      }
      const calendar = yield* calendarOver(lasting)
      const error = yield* Effect.flip(calendar.resolve(home_))
      assert.strictEqual(error._tag, "NotCovered")
      if (error._tag === "NotCovered") {
        assert.deepStrictEqual(error.starts, { firstDay: d("2027-01-04") })
        assert.strictEqual(error.reason, "Kliko cannot read New Collector's calendar for this address")
        assert.isFalse(error.transient)
      }
    }))

  it.effect("a collector with a first day and none before it answers from that day, and reports the days before", () =>
    Effect.gen(function*() {
      yield* at("2026-12-31T22:00:00Z")
      const fake = yield* fresh("2027-01-04")
      // Another collector's reason for leaving the municipality out does not hide the start.
      const other = yield* Testing.makeFake({
        id: "other",
        coverage: { served: [], excluded: [{ municipality: muni, reason: "only a PDF" }] }
      })
      const calendar = yield* calendarOver(other, fake)
      const house = yield* calendar.resolve(home_)
      assert.strictEqual(house.collector.id, "new")
      assert.deepStrictEqual(house.start, { firstDay: d("2027-01-04") })
      // Its days before the first day are never shown, and are reported as no one's in Kliko.
      assert.deepStrictEqual(yield* calendar.on(house, d("2027-01-01")), [])
      assert.deepStrictEqual(summary(yield* calendar.upcoming(house, { days: 4 })), ["2027-01-04 PAPER +4"])
      assert.deepStrictEqual(
        yield* gapsIn(calendar, house, { from: d("2027-01-01"), to: d("2027-01-05") }),
        [Calendar.Gap.BeforeStart({ days: { from: d("2027-01-01"), to: d("2027-01-03") }, firstDay: d("2027-01-04"), collector: "New Collector" })]
      )
      yield* at("2027-01-04T06:00:00Z")
      const later = yield* calendar.resolve(home_)
      assert.isUndefined(later.start)
      // After the start, a past day before it is still nobody's in Kliko, never a day without pickups.
      assert.deepStrictEqual(
        yield* gapsIn(calendar, later, { from: d("2027-01-02"), to: d("2027-01-04") }),
        [Calendar.Gap.BeforeStart({ days: { from: d("2027-01-02"), to: d("2027-01-03") }, firstDay: d("2027-01-04"), collector: "New Collector" })]
      )
    }))

  it.effect("before the first day, names the collector outside Kliko that collects until then", () =>
    Effect.gen(function*() {
      yield* at("2027-01-03T10:00:00Z")
      const previous = { collector: "Vorige", website: "https://vorige.example" }
      const calendar = yield* calendarOver(yield* fresh("2027-01-04", { starts: [{ municipality: muni, firstDay: d("2027-01-04"), previous }] }))
      const house = yield* calendar.resolve(home_)
      assert.deepStrictEqual(house.start, { firstDay: d("2027-01-04"), previous })
      assert.deepStrictEqual(
        yield* gapsIn(calendar, house, { from: d("2027-01-03"), to: d("2027-01-04") }),
        [Calendar.Gap.BeforeStart({ days: { from: d("2027-01-03"), to: d("2027-01-03") }, firstDay: d("2027-01-04"), collector: "New Collector", previous })]
      )
      // Switched off before its first day, the answer keeps the day and the pointer.
      const paused = yield* calendarOver(Collector.withdraw(yield* fresh("2027-01-04", { starts: [{ municipality: muni, firstDay: d("2027-01-04"), previous }] }), "paused"))
      const error = yield* Effect.flip(paused.resolve(home_))
      assert.deepStrictEqual(error._tag === "NotCovered" ? error.starts : undefined, { firstDay: d("2027-01-04"), previous })
    }))

  it.effect("refuses a collector outside Kliko before a first day that a collector in Kliko hands over", () =>
    Effect.gen(function*() {
      const previous = { collector: "Vorige", website: "https://vorige.example" }
      const exit = yield* Effect.exit(calendarOver(
        yield* old(),
        yield* fresh("2027-01-04", { starts: [{ municipality: muni, firstDay: d("2027-01-04"), previous }] })
      ))
      assert.include(refusal(exit), "\"new\" names Vorige before it in 9999, which a collector in Kliko hands over")
    }))

  it.effect("accepts a collector that starts after one outside Kliko and later hands over itself", () =>
    Effect.gen(function*() {
      const previous = { collector: "Vorige", website: "https://vorige.example" }
      const exit = yield* Effect.exit(calendarOver(yield* fresh("2027-01-04", {
        starts: [{ municipality: muni, firstDay: d("2027-01-04"), previous }],
        handovers: [{ municipality: muni, lastDay: d("2028-12-31"), to: "Later" }]
      })))
      assert.isTrue(Exit.isSuccess(exit))
    }))

  it.effect("a handover with no next collector in Kliko reports the days after, and the calendar ends on the last day", () =>
    Effect.gen(function*() {
      yield* at("2027-01-01T10:00:00Z")
      const calendar = yield* calendarOver(yield* old())
      const house = yield* calendar.resolve(home_)
      assert.deepStrictEqual(house.handover, Calendar.UpcomingHandover.Ends({ lastDay: d("2027-01-03"), to: "Nieuw" }))
      assert.deepStrictEqual(yield* calendar.knownUntil(house), Option.some(d("2027-01-03")))
      assert.deepStrictEqual(yield* calendar.on(house, d("2027-01-04")), [])
      assert.deepStrictEqual(
        yield* gapsIn(calendar, house, { from: d("2027-01-03"), to: d("2027-01-04") }),
        [Calendar.Gap.AfterLastDay({ days: { from: d("2027-01-04"), to: d("2027-01-04") }, lastDay: d("2027-01-03"), next: "Nieuw" })]
      )
    }))

  it.effect("routes a postcode across two municipalities of one collector by the one it serves today", () =>
    Effect.gen(function*() {
      yield* at("2026-12-14T10:00:00Z")
      const pending = Municipality.make("9997", "Later")
      // Listed first and started later: the first served municipality would route by the wrong window.
      const fake = yield* Testing.makeFake({
        coverage: { served: [pending, muni], excluded: [], starts: [{ municipality: pending, firstDay: d("2027-01-04") }] }
      })
      const calendar = yield* calendarWith(Testing.makeLocator({ "0000ZZ": [pending, muni] }), fake)
      const house = yield* calendar.resolve(home_)
      assert.deepStrictEqual(house.municipality, muni)
      assert.isUndefined(house.start)
      assert.deepStrictEqual(yield* calendar.on(house, d("2026-12-16")), [PickupType.Paper])
      assert.strictEqual((yield* fake.calls).findAddresses, 1, "the collector is asked once")
    }))

  it.effect("starts when one collector hands over the day before the other starts", () =>
    Effect.gen(function*() {
      assert.isTrue(Exit.isSuccess(yield* Effect.exit(switching)))
    }))

  it.effect("accepts a switch whatever the order, with each side dated on its other end too", () =>
    Effect.gen(function*() {
      // The new collector also hands over later; the old one also started earlier.
      const before = yield* old("2027-01-03", {
        starts: [{ municipality: muni, firstDay: d("2026-01-01") }],
        handovers: [{ municipality: muni, lastDay: d("2027-01-03"), to: "New" }]
      })
      const after = yield* fresh("2027-01-04", { handovers: [{ municipality: muni, lastDay: d("2028-12-31"), to: "Later" }] })
      assert.isTrue(Exit.isSuccess(yield* Effect.exit(calendarOver(after, before))))
      assert.isTrue(Exit.isSuccess(yield* Effect.exit(calendarOver(before, after))))
    }))

  it.effect("refuses a gap between the last day and the first", () =>
    Effect.gen(function*() {
      const exit = yield* Effect.exit(calendarOver(yield* old("2027-01-02"), yield* fresh("2027-01-04")))
      assert.include(refusal(exit), "switches from \"old\" (last day 2027-01-02) to \"new\" (first day 2027-01-04) with a gap")
    }))

  it.effect("refuses an overlap", () =>
    Effect.gen(function*() {
      const exit = yield* Effect.exit(calendarOver(yield* old("2027-01-04"), yield* fresh("2027-01-04")))
      assert.include(refusal(exit), "with an overlap")
    }))

  it.effect("refuses a first day while another collector serves the municipality with no handover", () =>
    Effect.gen(function*() {
      const exit = yield* Effect.exit(calendarOver(yield* old("2027-01-03", { handovers: [] }), yield* fresh()))
      assert.include(refusal(exit), "served by two collectors (\"old\", \"new\") without a switch")
    }))

  it.effect("refuses a handover meeting a collector with no first day", () =>
    Effect.gen(function*() {
      const exit = yield* Effect.exit(calendarOver(yield* old(), yield* fresh("2027-01-04", { starts: [] })))
      assert.include(refusal(exit), "without a switch")
    }))

  it.effect("refuses a third collector in a switch", () =>
    Effect.gen(function*() {
      const third = yield* Testing.makeFake({ id: "third", coverage: { served: [muni], excluded: [] } })
      const exit = yield* Effect.exit(calendarOver(yield* old(), yield* fresh(), third))
      assert.include(refusal(exit), "municipality 9999 is served by 3 collectors")
    }))

  it.effect("refuses a first day for a municipality the collector does not serve, or listed twice", () =>
    Effect.gen(function*() {
      const elsewhere = Municipality.make("9998", "Elders")
      const stray = yield* Effect.exit(calendarOver(yield* fresh("2027-01-04", { starts: [{ municipality: elsewhere, firstDay: d("2027-01-04") }] })))
      assert.include(refusal(stray), "\"new\" starts 9998, which it does not serve")
      const twice = yield* Effect.exit(calendarOver(yield* fresh("2027-01-04", {
        starts: [{ municipality: muni, firstDay: d("2027-01-04") }, { municipality: muni, firstDay: d("2027-02-01") }]
      })))
      assert.include(refusal(twice), "\"new\" starts 9999 twice")
    }))

  it.effect("refuses a first day after the same collector's last day", () =>
    Effect.gen(function*() {
      const exit = yield* Effect.exit(calendarOver(yield* fresh("2027-01-04", {
        handovers: [{ municipality: muni, lastDay: d("2027-01-03"), to: "Elders" }]
      })))
      assert.include(refusal(exit), "\"new\" starts 9999 on 2027-01-04, after its last day 2027-01-03")
    }))

  it.effect("still starts when either side of a switch is switched off", () =>
    Effect.gen(function*() {
      yield* at("2027-01-01T10:00:00Z")
      const withoutNew = yield* calendarOver(yield* old(), Collector.withdraw(yield* fresh(), "switched off"))
      const house = yield* withoutNew.resolve(home_)
      assert.deepStrictEqual(house.handover, Calendar.UpcomingHandover.Ends({ lastDay: d("2027-01-03"), to: "Nieuw" }))
      const withoutOld = yield* calendarOver(Collector.withdraw(yield* old(), "switched off"), yield* fresh())
      assert.deepStrictEqual((yield* withoutOld.resolve(home_)).start, { firstDay: d("2027-01-04") })
    }))

  it.effect("a postcode across two municipalities of one collector, one handed over, routes by the one it still serves", () =>
    Effect.gen(function*() {
      yield* at("2027-01-10T10:00:00Z")
      const gone = Municipality.make("9997", "Vroeger")
      const fake = yield* Testing.makeFake({
        coverage: { served: [gone, muni], excluded: [], handovers: [{ municipality: gone, lastDay: d("2027-01-03"), to: "Elders" }] }
      })
      const calendar = yield* calendarWith(Testing.makeLocator({ "0000ZZ": [gone, muni] }), fake)
      const house = yield* calendar.resolve(home_)
      assert.deepStrictEqual(house.municipality, muni)
      assert.isUndefined(house.handover)
    }))

  it.effect("a collector switched off before its first day keeps the day in the answer", () =>
    Effect.gen(function*() {
      yield* at("2027-01-01T10:00:00Z")
      const calendar = yield* calendarOver(Collector.withdraw(yield* fresh(), "paused"))
      const error = yield* Effect.flip(calendar.resolve(home_))
      assert.strictEqual(error._tag, "NotCovered")
      if (error._tag === "NotCovered") {
        assert.deepStrictEqual(error.starts, { firstDay: d("2027-01-04") })
        assert.strictEqual(error.reason, "paused")
      }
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
