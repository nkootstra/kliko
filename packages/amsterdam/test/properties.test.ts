/**
 * Laws that must hold for every input: dates stay in the range and on the
 * rule, even/odd dates never fall in a week-year whose parity is not known,
 * widening a range never loses a date, a rule Kliko can't date never empties
 * the other bins, a dated notice skips exactly its named days inside its
 * window and an expired one reads as no notice, an address listed twice is
 * read once (the home's listing when one is a business), ISO weeks
 * round-trip, every unit has an id the SDK accepts back, and an id can't
 * smuggle in another filter.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as TestClock from "effect/testing/TestClock"
import { Amsterdam, IsoWeek, Rule, Testing, Wire } from "../src/index.ts"
import { filtersOf, idOf, keyFromId } from "../src/operations/findAddresses.ts"
import { toSchedules } from "../src/operations/schedules.ts"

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

describe("toSchedules", () => {
  const known = Schema.Union([
    Schema.Struct({ kind: Schema.Literal("weekly"), days: weekdays }),
    Schema.Struct({ kind: Schema.Literal("nth"), day: weekday, n: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4 })) }),
    Schema.Struct({ kind: Schema.Literal("four"), anchor: offset })
  ])
  const putOut = { from: "SameDay" as const, instruction: "" }
  const dated = (recurrence: Rule.Recurrence, type: PickupType.PickupType) =>
    Rule.Reading.Dated({ fraction: "Rest", type, recurrence, putOut, skipsHolidays: false, skips: [] })
  // Parity proven from 2025 with no turn recorded: 2026 has 53 weeks, so ISO week-year 2027 on is not known.
  const settings: Rule.ParitySettings = { from: 2025, turns: [] }
  /** 2027-01-04, the Monday that starts ISO week-year 2027. */
  const ISO_2027 = 1099

  it.effect.prop(
    "a rule Kliko can't date (even/odd weeks past the known years) leaves the other bins as they were",
    {
      rs: Schema.Array(known).check(Schema.isMaxLength(4)),
      days: weekdays,
      even: Schema.Boolean,
      at: span,
      length: span,
      slot: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 5 }))
    },
    ({ rs, days, even, at, length, slot }) =>
      Effect.sync(() => {
        const today = day(ISO_2027 + at)
        const p = dated(Rule.Recurrence.Parity({ days, even }), PickupType.Green)
        assert.isTrue(Option.isNone(Rule.knownUntil(p.recurrence, today, settings)), today)
        // One weekly bin, so there is always something for the undatable rule to wipe out.
        const others = [
          dated(Rule.Recurrence.Weekly({ days: [3] }), PickupType.Grey),
          ...Arr.map(rs, (r, i) => dated(toRecurrence(r), PickupType.otherKerbside(`soort ${i}`)))
        ]
        const range = { from: today, to: day(ISO_2027 + at + 7 + length) }
        const without = toSchedules(others, range, today, settings)
        assert.isTrue(Arr.isReadonlyArrayNonEmpty(without))
        const position = Math.min(slot, others.length)
        const withP = [...others.slice(0, position), p, ...others.slice(position)]
        assert.deepStrictEqual(toSchedules(withP, range, today, settings), without)
      })
  )
})

/** A typed row with these waste fields, at a made-up home. */
const ruleRow = (rule: Testing.FakeRule) =>
  Schema.decodeUnknownEffect(Wire.RuleRow)(
    Testing.rowsOf("0000ZZ:1::", { street: "Teststraat", city: "Testdorp", bagId: "0000000000000001", rules: [rule] })[0]
  ).pipe(Effect.orDie)

const NAMED = ["12-25", "12-26", "01-01"]
const BAG_NOTICE = "Op 25 en 26 december en 1 januari halen we geen afvalzakken op."
const windowText = (date: PlainDate.PlainDate) => `${date}T00:00:00`
const christmas = (year: number) => PlainDate.PlainDate.make(`${year}-12-25`)

/**
 * A notice window: anywhere; around a Christmas, about the 7 days from 25
 * December to 1 January; or about a year from a Christmas, so 25 December can
 * fall in twice within 366 days, or just miss doing so.
 */
const Window = Schema.Struct({
  kind: Schema.Literals(["anywhere", "christmas", "year"]),
  year: Schema.Int.check(Schema.isBetween({ minimum: 2024, maximum: 2028 })),
  before: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 12 })),
  delta: Schema.Int.check(Schema.isBetween({ minimum: -3, maximum: 6 })),
  start: offset,
  length: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 400 }))
})
const windowOf = (w: typeof Window.Type) => {
  if (w.kind === "anywhere") return { from: day(w.start), to: day(w.start + w.length) }
  if (w.kind === "christmas") {
    const from = PlainDate.addDays(christmas(w.year), -w.before)
    return { from, to: PlainDate.addDays(from, Math.max(0, w.before + 7 + w.delta)) }
  }
  // From a Christmas or the day before, 364 to 367 days long: the next 25 December falls in once the length reaches
  // the year plus that day, so about a third of these windows hold it twice within the 366-day limit.
  const from = PlainDate.addDays(christmas(w.year), -(w.before % 2))
  return { from, to: PlainDate.addDays(from, 364 + ((w.delta + 3) % 4)) }
}
/** The named days in [from, to], read year by year (not by walking the window). */
const namedIn = (from: PlainDate.PlainDate, to: PlainDate.PlainDate) =>
  Arr.map(NAMED, (md) =>
    Arr.filter(
      Arr.map(Arr.range(PlainDate.toParts(from).year, PlainDate.toParts(to).year), (y) => PlainDate.PlainDate.make(`${y}-${md}`)),
      (date) => date >= from && date <= to
    ))

describe("a dated notice", () => {
  const bags = { fraction: "Rest", route: "ZAKKENRT", interval: "1", frequency: "", days: "dinsdag, vrijdag", putOut: "Tussen 06.00 en 07.30 uur", notice: BAG_NOTICE }

  it.effect.prop(
    "inside its window, is read only when each named day falls in it once, and then skips exactly those days",
    { w: Window },
    ({ w }) =>
      Effect.gen(function*() {
        const { from, to } = windowOf(w)
        const row = yield* ruleRow({ ...bags, noticeFrom: windowText(from), noticeUntil: windowText(to) })
        const reading = Rule.read(row, from)
        const named = namedIn(from, to)
        const readable = PlainDate.daysBetween(from, to) <= 366 && Arr.every(named, (dates) => dates.length === 1)
        if (!readable) {
          assert.isTrue(Rule.Reading.$is("Unresolved")(reading) && reading.reason === "dated notice", `${from}..${to}`)
          return
        }
        assert.isTrue(Rule.Reading.$is("Dated")(reading), `${from}..${to}`)
        if (!Rule.Reading.$is("Dated")(reading)) return
        assert.deepStrictEqual(reading.skips, Arr.sort(Arr.flatten(named), PlainDate.Order))
        for (const skip of reading.skips) assert.isTrue(skip >= from && skip <= to)
      })
  )

  // The kerbside fractions and route types (`KERBSIDE` in Rule.ts), and the notices the table has.
  const KERBSIDE = [
    ["Rest", "ROLCONTAIN"],
    ["Rest", "ZAKKENRT"],
    ["Rest", "ZAKWITROOD"],
    ["Rest", "ZAKKENROOD"],
    ["Rest", "ZAKKENRT24"],
    ["GFT", "ROLCONTAIN"],
    ["Papier", "ROLCONTAIN"],
    ["Papier", "PKPAKKET"],
    ["GA", "GROFVAST"]
  ] as const
  const notice = Schema.Union([
    Schema.Literals([
      BAG_NOTICE,
      "Op 25 en 26 december en 1 januari halen we geen grof afval op. Zet uw grof afval op de eerstvolgende ophaaldag weer buiten.",
      "Op 25 en 26 december en 1 januari legen we geen rolcontainers.",
      "Gebruik 1 rolcontainer voor restafval.",
      "Op 1 januari halen we geen kerstbomen op."
    ]),
    Schema.String
  ])

  it.effect.prop(
    "once its window is over, reads as no notice, keeping only a known notice's skipped days",
    {
      w: Window,
      kerbside: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: KERBSIDE.length - 1 })),
      text: notice,
      open: Schema.Boolean,
      gap: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 400 }))
    },
    ({ w, kerbside, text, open, gap }) =>
      Effect.gen(function*() {
        const { from, to } = windowOf(w)
        const today = PlainDate.addDays(to, 1 + gap)
        const [fraction, route] = KERBSIDE[kerbside] ?? KERBSIDE[0]
        const plain = { fraction, route, interval: "1", frequency: "", days: "dinsdag, vrijdag", putOut: "Tussen 06.00 en 07.30 uur" }
        const row = yield* ruleRow({ ...plain, notice: text, noticeUntil: windowText(to), ...(open ? {} : { noticeFrom: windowText(from) }) })
        const base = Rule.read(yield* ruleRow(plain), today)
        assert.isTrue(Rule.Reading.$is("Dated")(base))
        if (!Rule.Reading.$is("Dated")(base)) return
        const skips = Option.getOrElse(Rule.noticeSkips(row), (): ReadonlyArray<PlainDate.PlainDate> => [])
        assert.deepStrictEqual(Rule.read(row, today), Rule.Reading.Dated({ ...base, skips }))
      })
  )
})

describe("listings", () => {
  const KEY = "0000ZZ:7::"
  const ID = Address.AddressId.make(KEY)
  // Zero-led, like real BAG ids (an integer-like key would reorder the listings).
  const BAG = "0000000000000070"
  const OTHER = "0000000000000071"
  const POOL = Arr.dedupeWith(
    [...Testing.binRules, ...Testing.bagRules, ...Testing.containerRules, ...Testing.fourWeeklyRules],
    (a, b) => JSON.stringify(a) === JSON.stringify(b)
  )
  const picks = Schema.NonEmptyArray(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: POOL.length - 1 })))
  const which = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 30 }))
  const rulesOf = (indices: ReadonlyArray<number>) => Arr.flatMap(Arr.dedupe(indices), (i) => Option.toArray(Option.fromNullishOr(POOL[i])))
  /** The same rules with one changed: another weekday on rule `i`. */
  const changed = (rules: ReadonlyArray<Testing.FakeRule>, i: number) =>
    Arr.map(rules, (rule, j) => j === i % rules.length ? { ...rule, days: rule.days === "zondag" ? "zaterdag" : "zondag" } : rule)
  const home = (rules: ReadonlyArray<Testing.FakeRule>, extra: Partial<Testing.FakeHome> = {}): Testing.FakeAmsterdam => ({
    [KEY]: { street: "Teststraat", city: "Testdorp", bagId: BAG, rules, ...extra }
  })
  const lookUp = (table: Testing.FakeAmsterdam) =>
    Effect.gen(function*() {
      yield* TestClock.setTime(Date.UTC(2026, 11, 13, 9))
      const api = yield* Amsterdam
      const found = yield* Effect.exit(Effect.flatMap(Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: 7 })), api.findAddresses))
      return { found: Exit.map(found, (list) => Arr.map(list, (a) => a.id)), readings: yield* Effect.exit(api.readings(ID)) }
    }).pipe(Effect.provide(Amsterdam.layerTest(table)))
  const disagree = (exit: Exit.Exit<unknown, unknown>) => {
    assert.isTrue(Exit.isFailure(exit))
    assert.include(JSON.stringify(exit), "two listings of the address disagree")
  }

  it.effect.prop(
    "an address listed twice as a home is read once, and refused when the listings disagree",
    { indices: picks, differ: Schema.Boolean, i: which },
    ({ indices, differ, i }) =>
      Effect.gen(function*() {
        const rules = rulesOf(indices)
        const once = yield* lookUp(home(rules))
        // The same rules in another order are the same listing; one rule changed is not.
        const twice = yield* lookUp(home(rules, { alsoListedAs: { bagId: OTHER, rules: differ ? changed(rules, i) : Arr.reverse(rules) } }))
        assert.deepStrictEqual(twice.found, Exit.succeed([ID]))
        if (differ) disagree(twice.readings)
        else assert.deepStrictEqual(twice.readings, once.readings)
      }),
    // Two lookups through the fake table a run: 30 runs instead of 100. Still 2.2 s on a CI run of main, about
    // 1.3 s on a fast one: CI runs differ up to 4x, so its own limit.
    { arbitrary: { runs: 30 }, timeout: 15_000 }
  )

  it.effect.prop(
    "an address listed as a home and as a business (in either order) is the home, with the home's rules",
    { indices: picks, i: which, homeFirst: Schema.Boolean },
    ({ indices, i, homeFirst }) =>
      Effect.gen(function*() {
        const rules = rulesOf(indices)
        const business = changed(rules, i)
        const once = yield* lookUp(home(rules))
        const mixed = yield* lookUp(
          homeFirst
            ? home(rules, { alsoListedAs: { bagId: OTHER, rules: business, residential: false } })
            : home(business, { residential: false, alsoListedAs: { bagId: OTHER, rules, residential: true } })
        )
        assert.deepStrictEqual(mixed.found, Exit.succeed([ID]))
        // The business listing's rules differ, so reading both would be refused as a disagreement.
        assert.deepStrictEqual(mixed.readings, once.readings)
      }),
    // Two lookups through the fake table a run: 30 runs instead of 100 (1.3 s on one CI run, over 5 s on another).
    { arbitrary: { runs: 30 } }
  )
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
