/**
 * Laws that must hold for every input, not just the examples in
 * values.test.ts. Inputs come from `effect/Arbitrary`; a failure shrinks to
 * the smallest counterexample.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Arbitrary from "effect/Arbitrary"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as KVS from "effect/persistence/KeyValueStore"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"
import { TestClock } from "effect/testing"
import {
  Address,
  Calendar,
  Collector,
  PickupType,
  PlainDate,
  PostCode,
  type PutOut,
  ResponseCache,
  schedulesByType,
  SealedStore,
  Testing
} from "../src/index.ts"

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

describe("schedulesByType", () => {
  const pickups = Arbitrary.array(
    Arbitrary.all({ type, date, code: Arbitrary.schema(Schema.Literals(["a", "b", "c"])) }),
    { maxLength: 12 }
  )
  const rules: Readonly<Record<string, PutOut>> = {
    a: { from: "EveningBefore", instruction: "Avond" },
    b: { from: "SameDay", instruction: "Ochtend", earliest: "06:00" }
  }
  const ruleOf = (pickup: { readonly code: string }) => Option.fromNullishOr(rules[pickup.code])

  it.effect.prop(
    "one schedule per type in PickupType.Order, its days once in date order, put-out from its first pickup or no key",
    [pickups],
    ([input]) =>
      Effect.sync(() => {
        const schedules = schedulesByType(input, ruleOf)
        const types = Arr.dedupeWith(Arr.map(input, (p) => p.type), PickupType.equals)
        assert.strictEqual(schedules.length, types.length)
        schedules.forEach((schedule, i) => {
          const previous = schedules[i - 1]
          if (previous !== undefined) assert.isTrue(PickupType.Order(previous.type, schedule.type) < 0, "strictly in PickupType.Order")
          const own = Arr.filter(input, (p) => PickupType.equals(p.type, schedule.type))
          assert.deepStrictEqual(schedule.dates, Arr.dedupe(Arr.sort(Arr.map(own, (p) => p.date), PlainDate.Order)))
          Option.match(Option.flatMap(Arr.head(own), ruleOf), {
            onNone: () => assert.isFalse("putOut" in schedule, "no putOut key without a rule"),
            onSome: (rule) => assert.deepStrictEqual(schedule.putOut, rule)
          })
        })
        assert.deepStrictEqual(Arr.map(schedulesByType(input), (s) => Object.keys(s)), Arr.map(schedules, () => ["type", "dates"]))
      })
  )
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

describe("PickupType kerbside", () => {
  type Side = "kerbside" | "unverified" | "dropOff"
  const anyType = Arbitrary.schema(Schema.Struct({
    kind: Schema.Literals(["known", "other", "unknown"]),
    key: Schema.Literals([...PickupType.KnownPickupTypeKey.literals, "BULKY"]),
    text: Schema.String
  })).pipe(Arbitrary.map(({ key, kind, text }) =>
    kind === "known"
      ? PickupType.fromText(key)
      : kind === "other"
      ? PickupType.otherKerbside(text)
      : PickupType.PickupType.cases.Unknown.make({ text })
  ))
  /** Decided per tag: a new tag fails to compile here until it has a kerbside decision. */
  const sideOf = (type: PickupType.PickupType): Side =>
    PickupType.PickupType.match(type, {
      Grey: (): Side => "kerbside",
      Green: (): Side => "kerbside",
      Paper: (): Side => "kerbside",
      Tree: (): Side => "kerbside",
      Packages: (): Side => "kerbside",
      ResidualAndPackages: (): Side => "kerbside",
      Branches: (): Side => "kerbside",
      Textile: (): Side => "kerbside",
      MobileDropOff: (): Side => "dropOff",
      OtherKerbside: (): Side => "kerbside",
      Unknown: (): Side => "unverified"
    })

  it.effect.prop("every type is exactly one of: put out, bring to the truck, or unknown; an unmapped one is never put out", [anyType], ([type]) =>
    Effect.sync(() => {
      const sides: ReadonlyArray<readonly [Side, boolean]> = [
        ["kerbside", PickupType.isKerbside(type)],
        ["unverified", PickupType.isUnverified(type)],
        ["dropOff", PickupType.PickupType.guards.MobileDropOff(type)]
      ]
      assert.deepStrictEqual(Arr.map(Arr.filter(sides, ([, holds]) => holds), ([side]) => side), [sideOf(type)])
    }))
})

describe("Collector.selectAddress", () => {
  const letterOf = Schema.NullOr(Schema.Literals(["A", "B", "C"]))
  const additionOf = Schema.NullOr(Schema.Literals(["1", "2"]))
  it.effect.prop(
    "never answers a named letter or addition with another unit, and takes the exact unit when it is listed",
    { letter: letterOf, addition: additionOf, candidates: Schema.NonEmptyArray(Schema.Struct({ letter: letterOf, addition: additionOf })) },
    ({ addition, candidates, letter }) =>
      Effect.gen(function*() {
        const query = yield* Schema.decodeUnknownEffect(Address.AddressQuery)({
          postCode: "0000ZZ",
          houseNumber: "1",
          ...(letter === null ? {} : { houseLetter: letter }),
          ...(addition === null ? {} : { addition })
        })
        const listed = Arr.map(candidates, (c, i) => Testing.testAddress(`${1_000_000_000 + i}`, "1", c.letter, c.addition))
        const exit = yield* Effect.exit(Collector.selectAddress(query, listed))
        const exact = Arr.findFirst(listed, (a) => a.houseLetter === letter && a.addition === addition)
        if (Option.isSome(exact)) {
          assert.isTrue(Exit.isSuccess(exit) && exit.value === exact.value, "the exact unit")
        }
        if (Exit.isSuccess(exit)) {
          if (letter !== null) assert.strictEqual(exit.value.houseLetter, letter)
          if (addition !== null) assert.strictEqual(exit.value.addition, addition)
        }
      })
  )
})

/** Noon in Amsterdam (10:00 or 11:00 UTC) on a day, so "today" is that day whatever the season. */
const noonOn = (day: PlainDate.PlainDate) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(`${day}T10:00:00Z`)))

/** Every day from `first` for `count` days. */
const daysFrom = (first: PlainDate.PlainDate, count: number) => Arr.makeBy(count, (i) => PlainDate.addDays(first, i))

const homeOne = { postCode: "0000ZZ", houseNumber: 1 }

/** A Calendar over the given collectors, uncached, with `0000ZZ` in Testgemeente. */
const uncachedOver = (...collectors: Arr.NonEmptyReadonlyArray<Collector.WasteCollector>) =>
  Effect.provide(
    Effect.service(Calendar.Calendar),
    Calendar.layerOf(...collectors).pipe(Layer.provide(ResponseCache.layerNone), Layer.provide(Testing.layerLocator()))
  )

describe("Calendar across a switch", () => {
  const muni = Testing.testMunicipality
  /** The old collector's last day; the new one starts the day after. */
  const L = PlainDate.PlainDate.make("2027-03-31")
  const F = PlainDate.addDays(L, 1)
  const published = daysFrom(PlainDate.addDays(L, -90), 181)
  const isPublished = (day: PlainDate.PlainDate) => PlainDate.addDays(L, -90) <= day && day <= PlainDate.addDays(L, 90)
  /**
   * A collector that publishes `type` on every day from 90 days before the switch to 90 after, and answers every
   * schedules question with all of it, whatever days were asked: only the Calendar keeps another window's days out.
   */
  const daily = (id: string, name: string, type: PickupType.PickupType, coverage: Collector.Coverage) =>
    Effect.map(
      Testing.makeFake({ id, name, coverage, entries: [{ address: Testing.testAddress("1000000001", "1", null, null), schedules: [{ type, dates: published }] }] }),
      (fake) => ({
        fake,
        collector: {
          ...fake,
          schedules: (query: Collector.ScheduleQuery) => fake.schedules({ ...query, from: PlainDate.addDays(L, -90), to: PlainDate.addDays(L, 90) })
        } satisfies Collector.WasteCollector
      })
    )
  const oldOne = daily("old", "Old Collector", PickupType.Grey, {
    served: [muni],
    excluded: [],
    handovers: [{ municipality: muni, lastDay: L, to: "Nieuw" }]
  })
  const newOne = daily("new", "New Collector", PickupType.Paper, { served: [muni], excluded: [], starts: [{ municipality: muni, firstDay: F }] })
  const near = Schema.Int.check(Schema.isBetween({ minimum: -60, maximum: 60 }))
  const length = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 120 }))
  const shown = (pickups: ReadonlyArray<{ readonly date: PlainDate.PlainDate; readonly type: PickupType.PickupType }>) =>
    Arr.map(pickups, (p) => `${p.date} ${PickupType.key(p.type)}`)
  const gapsSeen = (gaps: ReadonlyArray<Calendar.Gap>) => Arr.map(gaps, (g) => `${g._tag} ${g.days.from}..${g.days.to}`)

  it.effect.prop(
    "resolves at the old collector through its last day, and never after it",
    { today: Schema.Int.check(Schema.isBetween({ minimum: -30, maximum: 30 })), withNext: Schema.Boolean, nextFirst: Schema.Boolean },
    ({ nextFirst, today, withNext }) =>
      Effect.gen(function*() {
        yield* noonOn(PlainDate.addDays(L, today))
        const before = (yield* oldOne).collector
        const after = (yield* newOne).collector
        const calendar = yield* (withNext ? (nextFirst ? uncachedOver(after, before) : uncachedOver(before, after)) : uncachedOver(before))
        const exit = yield* Effect.exit(calendar.resolve(homeOne))
        if (today <= 0 || withNext) {
          assert.isTrue(Exit.isSuccess(exit), "resolved")
          if (Exit.isSuccess(exit)) assert.strictEqual(exit.value.collector.id, today <= 0 ? "old" : "new")
        } else {
          const error = Exit.isFailure(exit) ? Option.getOrUndefined(Exit.findErrorOption(exit)) : undefined
          assert.strictEqual(error?._tag, "NotCovered")
          if (error?._tag === "NotCovered") assert.strictEqual(error.collector, "Nieuw")
        }
      })
  )

  it.effect.prop(
    "shows each day from the collector whose window holds it, the old one's never after its last day",
    { today: near, from: near, length, oldDown: Schema.Boolean, newDown: Schema.Boolean },
    ({ from, length, newDown, oldDown, today }) =>
      Effect.gen(function*() {
        yield* noonOn(PlainDate.addDays(L, today))
        const before = yield* oldOne
        const after = yield* newOne
        const calendar = yield* uncachedOver(after.collector, before.collector)
        const house = yield* calendar.resolve(homeOne)
        assert.strictEqual(house.collector.id, today <= 0 ? "old" : "new")
        const range = { from: PlainDate.addDays(L, from), to: PlainDate.addDays(L, from + length) }
        yield* before.fake.setDown(oldDown)
        yield* after.fake.setDown(newDown)
        const exit = yield* Effect.exit(calendar.answer(house, range))
        const locatedDown = today <= 0 ? oldDown : newDown
        if (Exit.isFailure(exit)) {
          assert.isTrue(locatedDown, "only the located collector's outage fails the question")
          assert.strictEqual(Option.getOrUndefined(Exit.findErrorOption(exit))?._tag, "CollectorUnavailable")
          return
        }
        assert.isFalse(locatedDown, "the located collector's outage fails the question")
        const answer = exit.value
        for (const pickup of answer.pickups) {
          assert.isTrue(range.from <= pickup.date && pickup.date <= range.to, `${pickup.date} in the range`)
          if (PickupType.equals(pickup.type, PickupType.Grey)) assert.isTrue(pickup.date <= L, `old collector's ${pickup.date} after ${L}`)
          if (PickupType.equals(pickup.type, PickupType.Paper)) assert.isTrue(pickup.date > L, `new collector's ${pickup.date} before ${F}`)
        }
        const inRange = Arr.filter(daysFrom(range.from, length + 1), isPublished)
        const afterDays = { from: range.from > L ? range.from : F, to: range.to }
        const beforeDays = { from: range.from, to: range.to < L ? range.to : L }
        if (today <= 0) {
          // Before the switch: the old collector's days through L, the new one's from F (a gap while it is down).
          const expected = Arr.flatMap(inRange, (day) => day <= L ? [`${day} GREY`] : newDown ? [] : [`${day} PAPER`])
          assert.deepStrictEqual(shown(answer.pickups), expected)
          assert.deepStrictEqual(gapsSeen(answer.gaps), newDown && range.to > L ? [`Unavailable ${afterDays.from}..${afterDays.to}`] : [])
        } else {
          // After the switch: the new collector's days from F only; the days before are one gap, never "no pickups".
          assert.deepStrictEqual(shown(answer.pickups), Arr.map(Arr.filter(inRange, (day) => day > L), (day) => `${day} PAPER`))
          assert.deepStrictEqual(gapsSeen(answer.gaps), range.from <= L ? [`BeforeStart ${beforeDays.from}..${beforeDays.to}`] : [])
          for (const gap of answer.gaps) if (gap._tag === "BeforeStart") assert.strictEqual(gap.firstDay, F)
        }
        if (!oldDown && !newDown) {
          assert.deepStrictEqual(shown(yield* calendar.pickups(house, range)), shown(answer.pickups), "pickups agrees with answer")
        }
      })
  )

  it.effect.prop(
    "a collector with no one before it in Kliko: every day before its first is one BeforeStart gap, before and after the start",
    { today: near, from: near, length },
    ({ from, length, today }) =>
      Effect.gen(function*() {
        yield* noonOn(PlainDate.addDays(F, today))
        const calendar = yield* uncachedOver((yield* newOne).collector)
        const house = yield* calendar.resolve(homeOne)
        assert.deepStrictEqual(house.start, today < 0 ? { firstDay: F } : undefined)
        const range = { from: PlainDate.addDays(F, from), to: PlainDate.addDays(F, from + length) }
        const answer = yield* calendar.answer(house, range)
        const inRange = Arr.filter(daysFrom(range.from, length + 1), isPublished)
        assert.deepStrictEqual(shown(answer.pickups), Arr.map(Arr.filter(inRange, (day) => day >= F), (day) => `${day} PAPER`))
        const before = { from: range.from, to: range.to < L ? range.to : L }
        assert.deepStrictEqual(gapsSeen(answer.gaps), range.from < F ? [`BeforeStart ${before.from}..${before.to}`] : [])
        for (const gap of answer.gaps) if (gap._tag === "BeforeStart") assert.strictEqual(gap.firstDay, F)
      })
  )
})

describe("Calendar.knownUntil", () => {
  const secret = Redacted.make(SealedStore.CacheSecret.make("a-test-secret-that-is-long-enough-1234"))
  const between = (minimum: number, maximum: number) => Schema.Int.check(Schema.isBetween({ minimum, maximum }))
  it.effect.prop(
    "is the last published day from 62 days back to a year ahead, never None for a calendar that ran out, from one cached read",
    {
      // 2000 through 2099.
      today: between(10_957, 47_481),
      past: Schema.Array(between(-Calendar.LOOKBACK_DAYS, -1)),
      ahead: Schema.Array(between(0, Calendar.MAX_RANGE_DAYS)),
      outside: Schema.Array(Schema.Union([between(-200, -Calendar.LOOKBACK_DAYS - 1), between(Calendar.MAX_RANGE_DAYS + 1, 500)])),
      runningAhead: Schema.Boolean
    },
    ({ ahead, outside, past, runningAhead, today }) =>
      Effect.gen(function*() {
        const day = PlainDate.fromEpochDay(today)
        yield* noonOn(day)
        // Half the calendars have run out: nothing from today on within the year, only days behind and far away.
        const offsets = [...past, ...(runningAhead ? ahead : []), ...outside]
        const dates = Arr.sort(Arr.dedupe(Arr.map(offsets, (o) => PlainDate.addDays(day, o))), PlainDate.Order)
        const fake = yield* Testing.makeFake({
          entries: [{ address: Testing.testAddress("1000000001", "1", null, null), schedules: [{ type: PickupType.Grey, dates }] }]
        })
        const calendar = yield* Effect.provide(
          Effect.service(Calendar.Calendar),
          Calendar.layerOf(fake).pipe(
            Layer.provide(ResponseCache.layer({ secret })),
            Layer.provide(Testing.layerLocator()),
            Layer.provide(KVS.layerMemory)
          )
        )
        const seen = Arr.filter(offsets, (o) => -Calendar.LOOKBACK_DAYS <= o && o <= Calendar.MAX_RANGE_DAYS)
        const expected = Arr.isReadonlyArrayNonEmpty(seen) ? Option.some(PlainDate.addDays(day, Math.max(...seen))) : Option.none()
        const house = yield* calendar.resolve(homeOne)
        assert.deepStrictEqual(yield* calendar.knownUntil(house), expected)
        assert.deepStrictEqual(yield* calendar.knownUntil(house), expected)
        assert.strictEqual((yield* fake.calls).schedules, 1, "the cached window holds every day knownUntil looks at")
      })
,
    // Each run builds a cached Calendar: 30 runs keep it near half a second on CI.
    { arbitrary: { runs: 30 } }
  )
})
