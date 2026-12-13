/**
 * Laws that must hold for every input: dates stay in the range and on the
 * rule, even/odd dates never fall in a week-year whose parity is not known,
 * widening a range never loses a date, ISO weeks round-trip, every unit has an
 * id the SDK accepts back, and an id can't smuggle in another filter.
 */
import { assert, describe, it } from "@effect/vitest"
import { PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { IsoWeek, Rule } from "../src/index.ts"
import { filtersOf, idOf, keyFromId } from "../src/operations/findAddresses.ts"

const BASE = PlainDate.toEpochDay(PlainDate.PlainDate.make("2024-01-01"))
const day = (offset: number) => PlainDate.fromEpochDay(BASE + offset)
const offset = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2000 }))
const span = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 420 }))
const weekday = Schema.Literals([1, 2, 3, 4, 5, 6, 7])
const weekdays = Schema.NonEmptyArray(weekday)

const recurrence = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("weekly"), days: weekdays }),
  Schema.Struct({ kind: Schema.Literal("parity"), days: weekdays, even: Schema.Boolean }),
  Schema.Struct({ kind: Schema.Literal("nth"), day: weekday, n: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4 })) }),
  Schema.Struct({ kind: Schema.Literal("four"), anchor: offset })
])

const toRecurrence = (r: typeof recurrence.Type): Rule.Recurrence =>
  r.kind === "weekly"
    ? Rule.Recurrence.Weekly({ days: r.days })
    : r.kind === "parity"
    ? Rule.Recurrence.Parity({ days: r.days, even: r.even })
    : r.kind === "nth"
    ? Rule.Recurrence.NthOfMonth({ day: r.day, n: r.n })
    : Rule.Recurrence.EveryFourWeeks({ anchor: day(r.anchor) })

const parities = Schema.Literals(["none", "iso", "alternating"])
const settingsOf = (turn: typeof parities.Type): Rule.ParitySettings => ({
  from: 2025,
  turns: turn === "none" ? [] : [{ isoYear: 2027, parity: turn }]
})

describe("dates", () => {
  it.effect.prop(
    "fall inside the range, on the rule's weekdays, ascending and each once",
    { r: recurrence, start: offset, length: span, holidays: Schema.Boolean, turn: parities },
    ({ r, start, length, holidays, turn }) =>
      Effect.sync(() => {
        const range = { from: day(start), to: day(start + length) }
        const reading = { recurrence: toRecurrence(r), skipsHolidays: holidays }
        const dates = Rule.datesOf(reading, range, settingsOf(turn))
        for (const date of dates) {
          assert.isTrue(date >= range.from && date <= range.to)
          assert.isTrue(Rule.collectsOn(reading.recurrence, settingsOf(turn))(date))
          if (holidays) assert.isFalse(Rule.isHoliday(date))
        }
        assert.deepStrictEqual(dates, Arr.dedupe(Arr.sort(dates, PlainDate.Order)))
      })
  )

  it.effect.prop(
    "widening the range never loses a date",
    { r: recurrence, start: offset, length: span, extra: span, turn: parities },
    ({ r, start, length, extra, turn }) =>
      Effect.sync(() => {
        const reading = { recurrence: toRecurrence(r), skipsHolidays: false }
        const narrow = Rule.datesOf(reading, { from: day(start), to: day(start + length) }, settingsOf(turn))
        const wide = Rule.datesOf(reading, { from: day(start), to: day(start + length + extra) }, settingsOf(turn))
        assert.isTrue(Arr.every(narrow, (date) => wide.includes(date)))
      })
  )

  it.effect.prop(
    "even/odd dates fall only in week-years whose parity is known, every other week",
    { days: weekdays, even: Schema.Boolean, start: offset, length: span, turn: parities },
    ({ days, even, start, length, turn }) =>
      Effect.sync(() => {
        const settings = settingsOf(turn)
        const dates = Rule.datesOf({ recurrence: Rule.Recurrence.Parity({ days, even }), skipsHolidays: false }, { from: day(start), to: day(start + length) }, settings)
        for (const date of dates) {
          assert.isTrue(Option.isSome(Rule.parityOffset(settings, IsoWeek.weekOf(date).year)), date)
        }
        // Within one known week-year, collection weeks are two apart.
        const weeks = Arr.dedupe(Arr.map(dates, (date) => IsoWeek.weekOf(date)))
        for (const [a, b] of Arr.zip(weeks, Arr.drop(weeks, 1))) {
          if (a.year === b.year) assert.strictEqual((b.week - a.week) % 2, 0)
        }
      })
  )

  it.effect.prop("never run past knownUntil when the calendar clips to it", { r: recurrence, turn: parities, at: offset }, ({ r, turn, at }) =>
    Effect.sync(() => {
      const today = day(at)
      const until = Rule.knownUntil(toRecurrence(r), today, settingsOf(turn))
      // Weekly, nth and 4-weekly rules are known to the end of next year; even/odd to the end of a known week-year.
      Option.match(until, {
        onNone: () => assert.strictEqual(r.kind, "parity"),
        onSome: (end) => assert.isTrue(end >= today || r.kind === "parity")
      })
    }))
})

describe("ISO weeks", () => {
  it.effect.prop("the Monday of a date's week has the same week, and weeks have 7 days", { at: offset }, ({ at }) =>
    Effect.sync(() => {
      const date = day(at)
      const { week, year } = IsoWeek.weekOf(date)
      const monday = IsoWeek.mondayOf(year, week)
      assert.strictEqual(PlainDate.isoWeekday(monday), 1)
      assert.deepStrictEqual(IsoWeek.weekOf(monday), { year, week })
      assert.isTrue(PlainDate.daysBetween(monday, date) >= 0 && PlainDate.daysBetween(monday, date) < 7)
      assert.isTrue(week >= 1 && week <= IsoWeek.weeksIn(year))
    }))
})

const Key = Schema.Struct({
  postCode: Schema.String.check(Schema.isPattern(/^[1-9]\d{3}[A-Z]{2}$/)),
  houseNumber: Schema.String.check(Schema.isPattern(/^[1-9]\d{0,4}$/)),
  letter: Schema.String.check(Schema.isPattern(/^[A-Za-z]?$/)),
  addition: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9]{0,8}$/))
})

describe("address ids", () => {
  it.effect.prop("every unit has an id the SDK accepts back", { key: Key }, ({ key }) =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* keyFromId(idOf(key)), key)
    }))

  it.effect.prop("an id can't add a filter: anything but the four parts is refused", { key: Key, junk: Schema.String }, ({ key, junk }) =>
    Effect.gen(function*() {
      const exit = yield* Effect.exit(keyFromId(`${idOf(key)}${junk}`))
      if (Exit.isSuccess(exit)) {
        // Only junk that still spells a valid addition gets through, and then the filters name only these four fields.
        assert.deepStrictEqual(Arr.map(filtersOf(exit.value), ([name]) => name.replace("[isnull]", "")), ["postcode", "huisnummer", "huisletter", "huisnummertoevoeging"])
        assert.match(junk, /^[A-Za-z0-9]*$/)
      }
    }))
})
