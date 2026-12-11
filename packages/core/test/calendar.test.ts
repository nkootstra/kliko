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
import { TestClock } from "effect/testing"
import { Address, Calendar, type Collector, PickupType, PlainDate, ResponseCache, Testing } from "../src/index.ts"

const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))

/** A Calendar over the given collectors, uncached. */
const calendarOver = (...collectors: Arr.NonEmptyReadonlyArray<Collector.WasteCollector>) =>
  Effect.provide(Effect.service(Calendar.Calendar), Calendar.layer(...Arr.map(collectors, Effect.succeed)).pipe(Layer.provide(ResponseCache.layerNone)))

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

describe("Calendar routing across collectors", () => {
  const elsewhere = Testing.makeFake({
    id: "elsewhere",
    name: "Elsewhere Afval",
    entries: [{
      address: Address.Address.make({
        ...Arr.headNonEmpty(Testing.sampleEntries).address,
        id: Address.Address.fields.id.make("2000000001"),
        houseNumber: "7"
      }),
      schedules: [{ type: PickupType.Paper, dates: [PlainDate.PlainDate.make("2026-12-14")] }]
    }]
  })

  it.effect("asks collectors in order; the first that knows the address serves it", () =>
    Effect.gen(function*() {
      const first = yield* Testing.makeFake()
      const second = yield* elsewhere
      const calendar = yield* calendarOver(first, second)
      const one = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })
      assert.strictEqual(one.collector.id, "fake")
      assert.strictEqual((yield* second.calls).findAddresses, 0, "never asked once the first answered")
      const seven = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 7 })
      assert.strictEqual(seven.collector.name, "Elsewhere Afval")
      const types = yield* calendar.on(seven, PlainDate.PlainDate.make("2026-12-14"))
      assert.deepStrictEqual(Arr.map(types, PickupType.key), ["PAPER"])
      assert.strictEqual((yield* first.calls).schedules, 0, "schedules come from the collector that serves the address")
    }))

  it.effect("skips a collector that is down when another serves the address", () =>
    Effect.gen(function*() {
      const first = yield* Testing.makeFake()
      yield* first.setDown(true)
      const calendar = yield* calendarOver(first, yield* elsewhere)
      const seven = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 7 })
      assert.strictEqual(seven.collector.id, "elsewhere")
    }))

  it.effect("reports the outage, not 'not found', when nobody else knows the address", () =>
    Effect.gen(function*() {
      const first = yield* Testing.makeFake()
      yield* first.setDown(true)
      const calendar = yield* calendarOver(first, yield* elsewhere)
      const error = yield* Effect.flip(calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 }))
      assert.strictEqual(error._tag, "CollectorUnavailable")
    }))

  it.effect("is not found only when every collector answered", () =>
    Effect.gen(function*() {
      const calendar = yield* calendarOver(yield* Testing.makeFake(), yield* elsewhere)
      const error = yield* Effect.flip(calendar.resolve({ postCode: "0000ZZ", houseNumber: 999 }))
      assert.strictEqual(error._tag, "AddressNotFound")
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

  it.effect("lists the collectors in the order they are asked", () =>
    Effect.gen(function*() {
      const calendar = yield* calendarOver(yield* Testing.makeFake(), yield* elsewhere)
      assert.deepStrictEqual(Arr.map(calendar.collectors, (c) => c.id), ["fake", "elsewhere"])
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
