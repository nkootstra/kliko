/**
 * Laws that must hold for every input, not just the examples in
 * values.test.ts. Inputs come from `effect/Arbitrary`; a failure shrinks to
 * the smallest counterexample.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Arbitrary from "effect/Arbitrary"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Schema from "effect/Schema"
import { Calendar, PickupType, PlainDate, PostCode } from "../src/index.ts"

/** Any date from 1970 through the year 9909. */
const date = Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2_900_000 }))).pipe(
  Arbitrary.map(PlainDate.fromEpochDay)
)
const offset = Schema.Int.check(Schema.isBetween({ minimum: -20_000, maximum: 20_000 }))

const letter = Schema.Literals([..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"])
const type = Arbitrary.schema(Schema.Literals([...PickupType.KnownPickupTypeKey.literals, "TEXTILE", "BULKY"])).pipe(
  Arbitrary.map(PickupType.fromText)
)

const sign = (n: number) => (n > 0 ? 1 : n < 0 ? -1 : 0)

describe("PostCode", () => {
  it.effect.prop(
    "accepts any casing, one inner space and surrounding blanks, and normalizes them away",
    {
      digits: Schema.Int.check(Schema.isBetween({ minimum: 1000, maximum: 9999 })),
      first: letter,
      second: letter,
      space: Schema.Boolean,
      pad: Schema.Literals(["", " ", "  "])
    },
    ({ digits, first, second, pad, space }) =>
      Effect.gen(function*() {
        const input = `${pad}${digits}${space ? " " : ""}${first}${second}${pad}`
        const decoded = yield* Schema.decodeUnknownEffect(PostCode)(input)
        assert.strictEqual(decoded, `${digits}${first.toUpperCase()}${second.toUpperCase()}`)
        assert.strictEqual(yield* Schema.decodeUnknownEffect(PostCode)(decoded), decoded, "idempotent")
      })
  )
})

describe("PlainDate", () => {
  it.effect.prop("addDays and daysBetween are inverses, and always give a real date", [date, offset], ([d, n]) =>
    Effect.gen(function*() {
      const moved = PlainDate.addDays(d, n)
      assert.strictEqual(PlainDate.daysBetween(d, moved), n)
      assert.strictEqual(PlainDate.addDays(moved, -n), d)
      assert.strictEqual(yield* Schema.decodeUnknownEffect(PlainDate.PlainDate)(moved), moved)
    }))

  it.effect.prop("addDays composes", [date, offset, offset], ([d, a, b]) =>
    Effect.sync(() => {
      assert.strictEqual(PlainDate.addDays(PlainDate.addDays(d, a), b), PlainDate.addDays(d, a + b))
    }))

  it.effect.prop("the weekday repeats every seven days and advances by one each day", [date], ([d]) =>
    Effect.sync(() => {
      assert.strictEqual(PlainDate.isoWeekday(PlainDate.addDays(d, 7)), PlainDate.isoWeekday(d))
      assert.strictEqual(PlainDate.isoWeekday(PlainDate.addDays(d, 1)), (PlainDate.isoWeekday(d) % 7) + 1)
    }))

  it.effect.prop("Order agrees with the calendar", [date, date], ([a, b]) =>
    Effect.sync(() => {
      assert.strictEqual(PlainDate.Order(a, b), sign(PlainDate.daysBetween(b, a)))
    }))

  it.effect.prop("firstOfYear and lastOfYear are real dates, 1 January and 31 December of the date's year", [date], ([d]) =>
    Effect.sync(() => {
      const { year } = PlainDate.toParts(d)
      const first = PlainDate.firstOfYear(year)
      const last = PlainDate.lastOfYear(year)
      assert.isTrue(Schema.is(PlainDate.PlainDate)(first) && Schema.is(PlainDate.PlainDate)(last))
      assert.deepStrictEqual([PlainDate.toParts(first), PlainDate.toParts(last)], [{ year, month: 1, day: 1 }, { year, month: 12, day: 31 }])
      assert.isTrue(PlainDate.daysBetween(first, d) >= 0 && PlainDate.daysBetween(d, last) >= 0)
      assert.include([364, 365], PlainDate.daysBetween(first, last))
      assert.strictEqual(PlainDate.addDays(last, 1), PlainDate.firstOfYear(year + 1))
    }))

  it.effect.prop("firstOfMonth is the first of the same month, at most 30 days back", [date], ([d]) =>
    Effect.sync(() => {
      const first = PlainDate.firstOfMonth(d)
      assert.strictEqual(first.slice(0, 7), d.slice(0, 7))
      assert.isTrue(first.endsWith("-01"))
      assert.isTrue(PlainDate.daysBetween(first, d) >= 0 && PlainDate.daysBetween(first, d) <= 30)
    }))
})

describe("PickupType", () => {
  it.effect.prop("key and fromText round-trip", [type], ([t]) =>
    Effect.sync(() => {
      assert.deepStrictEqual(PickupType.fromText(PickupType.key(t)), t)
    }))

  it.effect.prop("Order is a total order consistent with equals", [type, type, type], ([a, b, c]) =>
    Effect.sync(() => {
      assert.strictEqual(PickupType.Order(a, b), -PickupType.Order(b, a) || 0)
      assert.strictEqual(PickupType.Order(a, b) === 0, PickupType.equals(a, b))
      if (PickupType.Order(a, b) <= 0 && PickupType.Order(b, c) <= 0) {
        assert.isTrue(PickupType.Order(a, c) <= 0, "transitive")
      }
    }))
})

describe("Calendar.flatten", () => {
  const schedules = Arbitrary.array(
    Arbitrary.all({ type, dates: Arbitrary.array(date, { maxLength: 8 }) }),
    { maxLength: 6 }
  )

  it.effect.prop("keeps every pickup and sorts them by date, then type", [schedules], ([input]) =>
    Effect.sync(() => {
      const flat = Calendar.flatten(input)
      assert.strictEqual(flat.length, input.reduce((n, s) => n + s.dates.length, 0))
      const byDateThenType = Order.combine(
        Order.mapInput(PlainDate.Order, (p: (typeof flat)[number]) => p.date),
        Order.mapInput(PickupType.Order, (p: (typeof flat)[number]) => p.type)
      )
      flat.forEach((pickup, i) => {
        const previous = flat[i - 1]
        if (previous !== undefined) assert.isTrue(byDateThenType(previous, pickup) <= 0, `${previous.date} before ${pickup.date}`)
      })
    }))
})

describe("Calendar.piecesOf", () => {
  const small = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 60 }))
  const maybe = Schema.NullOr(Schema.Int.check(Schema.isBetween({ minimum: -30, maximum: 90 })))
  it.effect.prop(
    "cuts a range into ordered pieces that never overlap and are exactly the range",
    [date, small, maybe, maybe, Schema.Boolean],
    ([from, length, first, last, switches]) =>
      Effect.sync(() => {
        const range = { from, to: PlainDate.addDays(from, length) }
        const firstDay = first === null ? Option.none() : Option.some(PlainDate.addDays(from, first))
        const lastDay = last === null ? Option.none() : Option.map(firstDay, (f) => PlainDate.addDays(f, Math.abs(last))).pipe(
          Option.orElse(() => Option.some(PlainDate.addDays(from, last)))
        )
        const pieces = Calendar.piecesOf(range, { firstDay, lastDay }, switches)
        const days = pieces.map((p) => p.days)
        assert.isAbove(days.length, 0)
        assert.strictEqual(days[0]?.from, range.from)
        assert.strictEqual(days[days.length - 1]?.to, range.to)
        days.forEach((d, i) => {
          assert.isTrue(d.from <= d.to)
          const next = days[i + 1]
          if (next !== undefined) assert.strictEqual(PlainDate.addDays(d.to, 1), next.from)
        })
        // A day is Own exactly when the window holds it.
        pieces.forEach((p) => {
          const inside = (day: PlainDate.PlainDate) =>
            Option.match(firstDay, { onNone: () => true, onSome: (f) => f <= day }) &&
            Option.match(lastDay, { onNone: () => true, onSome: (l) => day <= l })
          assert.strictEqual(inside(p.days.from), p._tag === "Own")
          assert.strictEqual(inside(p.days.to), p._tag === "Own")
          if (p._tag === "Next") assert.isTrue(switches)
        })
      })
  )
})
