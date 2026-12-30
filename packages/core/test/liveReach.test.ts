/**
 * The live checks' bar for "the calendar runs ahead": next year in December,
 * two weeks out otherwise, moved (never lowered otherwise) by a dated switch.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { type Collector, Municipality, PickupType, PlainDate, Testing } from "../src/index.ts"

const d = (date: string) => PlainDate.PlainDate.make(date)
const window = (firstDay?: string, lastDay?: string): Collector.Window => ({
  firstDay: firstDay === undefined ? Option.none() : Option.some(d(firstDay)),
  lastDay: lastDay === undefined ? Option.none() : Option.some(d(lastDay))
})

describe("Testing.reach", () => {
  it("asks for next year in December and two weeks out otherwise", () => {
    assert.strictEqual(Testing.reach(d("2026-12-14")), "2027-01-31")
    assert.strictEqual(Testing.reach(d("2026-12-01")), "2027-01-31")
    assert.strictEqual(Testing.reach(d("2026-11-30")), "2026-12-14")
    assert.strictEqual(Testing.reach(d("2027-06-10"), window()), "2027-06-24")
  })

  // Today the Calendar routes nothing to a collector before its first day, so this only matters once a live
  // test can check a start ahead of its first day (see the follow-ups in docs/ARCHITECTURE.md).
  it("holds a collector that starts later to two weeks past its first day", () => {
    assert.strictEqual(Testing.reach(d("2026-12-14"), window("2027-01-01")), "2027-01-31")
    assert.strictEqual(Testing.reach(d("2026-12-14"), window("2027-07-01")), "2027-07-15")
    // A first day already past changes nothing.
    assert.strictEqual(Testing.reach(d("2027-06-10"), window("2027-01-01")), "2027-06-24")
  })

  it("holds a collector that hands over before the bar to its own calendar, up to its last day", () => {
    // Arnhem's handover: in December next year's calendar is required while the window reaches past January.
    assert.strictEqual(Testing.reach(d("2026-12-14"), window(undefined, "2027-06-30")), "2027-01-31")
    // Two weeks out from mid-June is past the last day: a pickup in its last two weeks is enough.
    assert.strictEqual(Testing.reach(d("2027-06-20"), window(undefined, "2027-06-30")), "2027-06-16")
    // In December, a collector handing over on 31 December owes no January.
    assert.strictEqual(Testing.reach(d("2026-12-14"), window(undefined, "2026-12-31")), "2026-12-17")
    // Never a window under two weeks: from early June, the bar stops at two weeks before the last day.
    assert.strictEqual(Testing.reach(d("2027-06-10"), window(undefined, "2027-06-30")), "2027-06-16")
    assert.strictEqual(Testing.reach(d("2027-06-15"), window(undefined, "2027-06-30")), "2027-06-16")
    // A last day well after the bar changes nothing.
    assert.strictEqual(Testing.reach(d("2027-05-01"), window(undefined, "2027-06-30")), "2027-05-15")
  })
})

describe("Testing.reach, for any day", () => {
  const between = (minimum: number, maximum: number) => Schema.Int.check(Schema.isBetween({ minimum, maximum }))
  it.effect.prop(
    "a last day caps the bar at two weeks before it and never raises it",
    // The last day is drawn around the bar without one, so it falls on both sides of the cap and within two weeks of it.
    { today: between(0, 2_900_000), first: Schema.NullOr(between(-30, 400)), last: between(-30, 60) },
    ({ first, last, today }) =>
      Effect.sync(() => {
        const day = PlainDate.fromEpochDay(today)
        const firstDay = first === null ? Option.none() : Option.some(PlainDate.addDays(day, first))
        const open = Testing.reach(day, { firstDay, lastDay: Option.none() })
        const lastDay = PlainDate.addDays(open, last)
        const cap = PlainDate.addDays(lastDay, -14)
        const capped = Testing.reach(day, { firstDay, lastDay: Option.some(lastDay) })
        assert.strictEqual(capped, PlainDate.daysBetween(cap, open) > 0 ? cap : open)
        assert.isAtLeast(PlainDate.daysBetween(capped, open), 0, "never past the bar without a last day")
      })
  )
})

describe("Testing.startsPassed", () => {
  it("names a start once its first day has passed, and none before", () => {
    const later = Municipality.make("9997", "Later")
    const collectors = [{
      id: "new",
      name: "New",
      coverage: { served: [later], excluded: [], starts: [{ municipality: later, firstDay: PlainDate.PlainDate.make("2027-01-01") }] }
    }]
    assert.deepStrictEqual(Testing.startsPassed(collectors, PlainDate.PlainDate.make("2027-01-01")), [], "not on the switch day")
    assert.deepStrictEqual(Testing.startsPassed(collectors, PlainDate.PlainDate.make("2027-01-02")), ["Later (2027-01-01)"])
  })
})

describe("Testing.firstAsked", () => {
  it("compares from the first day while it is ahead, and says whether it is", () => {
    const starting = window("2027-01-04")
    assert.isTrue(Testing.startsLater(starting, d("2026-12-14")))
    assert.strictEqual(Testing.firstAsked(starting, d("2026-12-14")), "2027-01-04")
    assert.isFalse(Testing.startsLater(starting, d("2027-01-04")))
    assert.strictEqual(Testing.firstAsked(starting, d("2027-02-01")), "2027-02-01")
    assert.isFalse(Testing.startsLater(window(), d("2026-12-14")))
    assert.strictEqual(Testing.firstAsked(window(), d("2026-12-14")), "2026-12-14")
  })
})

describe("Testing.calendarOf", () => {
  /** A home's verdict on `today`, from the days its collector lists since `lookBack`. */
  const verdict = (today: string, days: ReadonlyArray<string>, at = window()) =>
    Testing.calendarOf(days.map((day) => ({ date: d(day) })).filter((p) => p.date >= Testing.lookBack(d(today))), d(today), at)

  it("finds a home whose bins stopped at the turn of the year, before and after its last pickup", () => {
    const stopped = ["2026-12-15", "2026-12-29"]
    assert.strictEqual(verdict("2026-12-23", stopped), "thisYearOnly")
    assert.strictEqual(verdict("2026-12-30", stopped), "thisYearOnly")
    assert.strictEqual(verdict("2027-01-04", stopped), "thisYearOnly")
  })

  it("passes a home that goes on, and leaves out one without bins", () => {
    assert.strictEqual(verdict("2026-12-23", ["2026-12-22", "2027-02-02"]), "nextYear")
    assert.strictEqual(verdict("2027-01-04", ["2026-12-22", "2027-02-02"]), "nextYear")
    assert.strictEqual(verdict("2026-12-23", []), "noSchedule")
  })

  it("looks back as far as the Calendar does, and no further", () => {
    assert.strictEqual(verdict("2026-12-23", ["2026-10-22"]), "thisYearOnly")
    assert.strictEqual(verdict("2026-12-23", ["2026-10-21"]), "noSchedule")
  })

  it("holds a collector that hands over to its own days only", () => {
    const leaving = window(undefined, "2026-12-31")
    assert.strictEqual(verdict("2026-12-23", ["2026-12-22"], leaving), "nextYear")
    assert.strictEqual(verdict("2026-12-23", ["2026-12-10"], leaving), "thisYearOnly")
  })
})

describe("Testing.stoppedTypes", () => {
  const on = (type: PickupType.PickupType) => (date: string) => ({ date: d(date), type })
  const grey = Testing.every("2026-10-07", 14, "2027-12-29").map(on(PickupType.Grey))
  const paperUntil = (last: string) => Testing.every("2026-10-05", 28, last).map(on(PickupType.Paper))

  it("names a collection that stops at New Year while another goes on (Assen's PMD, Ermelo's paper)", () => {
    const packages = ["2026-10-15", "2026-11-12", "2026-12-15"].map(on(PickupType.Packages))
    assert.deepStrictEqual(Testing.stoppedTypes([...grey, ...packages], d("2026-12-10")), ["PACKAGES"])
    // Its last day already behind, in the look-back.
    assert.deepStrictEqual(Testing.stoppedTypes([...grey, ...packages], d("2027-01-04")), ["PACKAGES"])
    assert.deepStrictEqual(Testing.stoppedTypes([...grey, ...paperUntil("2027-12-31")], d("2026-12-10")), [])
  })

  it("counts nothing when every collection ends: that is calendarOf's thisYearOnly", () => {
    const greyUntil = Testing.every("2026-10-07", 14, "2026-12-30").map(on(PickupType.Grey))
    assert.deepStrictEqual(Testing.stoppedTypes([...greyUntil, ...paperUntil("2026-12-31")], d("2026-12-10")), [])
  })

  it("never counts Christmas trees, a collection under the collector's own label, or a drop-off", () => {
    const tree = [on(PickupType.Tree)("2027-01-09")]
    const kerst = [on(PickupType.otherKerbside("Kerstbomen"))("2027-01-09")]
    const unknown = [on(PickupType.PickupType.cases.Unknown.make({ text: "LUIERS" }))("2026-12-01")]
    const dropOff = [on(PickupType.MobileDropOff)("2026-12-01")]
    assert.deepStrictEqual(Testing.stoppedTypes([...grey, ...tree, ...kerst, ...unknown, ...dropOff], d("2026-12-10")), [])
  })

  it("outside December, a collection with a day within the year goes on: four-weekly and twice-a-year rounds are not stopped", () => {
    const branches = ["2027-03-15", "2027-10-11"].map(on(PickupType.Branches))
    assert.deepStrictEqual(Testing.stoppedTypes([...grey, ...paperUntil("2027-12-31"), ...branches], d("2027-04-01")), [])
    // Paper that ended in March, with grey going on: stopped.
    assert.deepStrictEqual(Testing.stoppedTypes([...grey, ...paperUntil("2027-03-01")], d("2027-04-01")), ["PAPER"])
  })

  it("stops looking at a handover's last day", () => {
    const window = { firstDay: Option.none(), lastDay: Option.some(d("2027-06-30")) }
    const greyUntil = Testing.every("2026-10-07", 14, "2027-06-30").map(on(PickupType.Grey))
    assert.deepStrictEqual(Testing.stoppedTypes([...greyUntil, ...paperUntil("2027-06-30")], d("2027-06-01"), window), [])
  })

  it("judges a stretch from eight weeks after the bar on, and none shorter", () => {
    // From 1 May the bar is two weeks out (15 May); the window's last day ends the stretch.
    const until = (last: string) => ({ firstDay: Option.none(), lastDay: Option.some(d(last)) })
    const home = [...Testing.every("2027-04-07", 7, "2027-07-31").map(on(PickupType.Grey)), ...["2027-04-05", "2027-04-26"].map(on(PickupType.Paper))]
    assert.deepStrictEqual(Testing.stoppedTypes(home, d("2027-05-01"), until("2027-07-10")), ["PAPER"], "56 days")
    assert.deepStrictEqual(Testing.stoppedTypes(home, d("2027-05-01"), until("2027-07-09")), [], "55 days")
  })

  it("counts a type only with a day on or before the bar", () => {
    // In December the bar is 31 January.
    const onBar = [on(PickupType.Paper)("2027-01-31")]
    assert.deepStrictEqual(Testing.stoppedTypes([...grey, ...onBar], d("2026-12-10")), ["PAPER"], "its last day on the bar")
    const onlyLater = [on(PickupType.Packages)("2027-12-20")]
    assert.deepStrictEqual(Testing.stoppedTypes([...grey, ...onlyLater], d("2026-12-10")), [], "no day before the bar: nothing stopped")
  })

  it("judges up to a year on, that day included and the next one not", () => {
    // From 10 December 2026 a year on is 11 December 2027 (366 days); paper's last day before the bar is 31 January.
    const paperAnd = (later: string) => [...grey, ...["2027-01-31", later].map(on(PickupType.Paper))]
    assert.deepStrictEqual(Testing.stoppedTypes(paperAnd("2027-12-11"), d("2026-12-10")), [], "a day on the year's last day goes on")
    assert.deepStrictEqual(Testing.stoppedTypes(paperAnd("2027-12-12"), d("2026-12-10")), ["PAPER"], "a day after it does not")
  })

  it("counts per type over the sampled homes", () => {
    assert.deepStrictEqual(Testing.countStopped([["PACKAGES"], [], ["PACKAGES", "PAPER"]]), { PACKAGES: 2, PAPER: 1 })
    assert.deepStrictEqual(Testing.countStopped([[], []]), {})
  })
})
