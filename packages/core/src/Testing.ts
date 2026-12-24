/**
 * An in-memory {@link WasteCollector} for tests: it serves the addresses and
 * schedules you give it, counts every call, and can be switched into an
 * outage. It matches the house letter as a prefix, as real providers do, so
 * unit selection and ambiguity are exercised for real.
 *
 * The sample data uses postcode `0000ZZ`, which no Dutch address has (real
 * postcodes start at 1000), so no real address is ever involved. It lies in
 * `Testgemeente` (code `9999`, which no municipality has), according to the
 * in-memory {@link makeLocator}.
 */
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import type * as Duration from "effect/Duration"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Ref from "effect/Ref"
import { Address, type AddressId, type AddressQuery } from "./Address.ts"
import { AddressRegister, type Interface as RegisterInterface, type RegisteredAddress } from "./AddressRegister.ts"
import { type CollectorInfo, type Located, LOOKBACK_DAYS } from "./Calendar.ts"
import type * as Collector from "./Collector.ts"
import { confirmUnlisted, notFoundFor, type ScheduleQuery, type WasteCollector, windowOf } from "./Collector.ts"
import { CollectorUnavailable, type FailureReason, LocatorUnavailable, transientOf } from "./errors.ts"
import { type Interface as LocatorInterface, Locator } from "./Locator.ts"
import * as Municipality from "./Municipality.ts"
import type { PickupSchedule } from "./PickupSchedule.ts"
import * as PickupType from "./PickupType.ts"
import * as PlainDate from "./PlainDate.ts"

export interface FakeEntry {
  readonly address: Address
  readonly schedules: ReadonlyArray<PickupSchedule>
}

/** The municipality the sample postcode `0000ZZ` lies in. */
export const testMunicipality: Municipality.Municipality = Municipality.make("9999", "Testgemeente")

export interface FakeCollector extends WasteCollector {
  /** How often each operation reached this collector. */
  readonly calls: Effect.Effect<{ readonly findAddresses: number; readonly schedules: number }>
  /** While down, every call fails with a `CollectorUnavailable` of `reason` (default `network`, transient). */
  readonly setDown: (down: boolean, reason?: FailureReason) => Effect.Effect<void>
  /** Publishes a new calendar, as a collector does when it moves a day for a holiday. */
  readonly setEntries: (entries: ReadonlyArray<FakeEntry>) => Effect.Effect<void>
}

/** Every `stepDays` days from `start` through `end`. */
export const every = (start: string, stepDays: number, end: string): ReadonlyArray<PlainDate.PlainDate> => {
  const first = PlainDate.toEpochDay(PlainDate.PlainDate.make(start))
  const last = PlainDate.toEpochDay(PlainDate.PlainDate.make(end))
  return Arr.makeBy(Math.max(0, Math.floor((last - first) / stepDays) + 1), (i) => PlainDate.fromEpochDay(first + i * stepDays))
}

/**
 * The sample schedule, December 2026 to June 2027: GREY every four weeks on
 * Fridays (New Year's Day moved to Saturday 2 January), GREEN fortnightly on
 * Mondays, PAPER every four weeks on Wednesdays, PACKAGES every four weeks on
 * Fridays, TREE once in January.
 */
export const sampleSchedules: ReadonlyArray<PickupSchedule> = [
  {
    type: PickupType.Grey,
    dates: Arr.map(every("2026-12-04", 28, "2027-06-30"), (d) => d === "2027-01-01" ? PlainDate.PlainDate.make("2027-01-02") : d)
  },
  { type: PickupType.Green, dates: every("2026-12-07", 14, "2027-06-30") },
  { type: PickupType.Paper, dates: every("2026-12-16", 28, "2027-06-30") },
  { type: PickupType.Tree, dates: [PlainDate.PlainDate.make("2027-01-09")] },
  { type: PickupType.Packages, dates: every("2026-12-11", 28, "2027-06-30") }
]

export const testAddress = (id: string, houseNumber: string, houseLetter: string | null, addition: string | null) =>
  Address.make({
    id: Address.fields.id.make(id),
    street: "Teststraat",
    houseNumber,
    houseLetter,
    addition,
    postCode: "0000ZZ",
    city: "Testdorp"
  })

const withoutGrey = Arr.filter(sampleSchedules, (schedule) => !PickupType.equals(schedule.type, PickupType.Grey))

/** A fake that is down fails with `reason` (`network` unless the test names another), transient as the reason is. */
const downAs = (reason: FailureReason) => ({ reason, transient: Option.getOrElse(transientOf(reason), () => true) })

/** `0000ZZ 1` with the full sample schedule, and three units at `0000ZZ 2`: `2A-1`, `2A-2` and `2B-1`. */
export const sampleEntries: Arr.NonEmptyReadonlyArray<FakeEntry> = [
  { address: testAddress("1000000001", "1", null, null), schedules: sampleSchedules },
  { address: testAddress("1000000002", "2", "A", "1"), schedules: withoutGrey },
  { address: testAddress("1000000003", "2", "A", "2"), schedules: withoutGrey },
  { address: testAddress("1000000004", "2", "B", "1"), schedules: withoutGrey }
]

const matches = (query: AddressQuery) => (address: Address): boolean =>
  address.postCode === query.postCode &&
  address.houseNumber === query.houseNumber &&
  (address.houseLetter ?? "").startsWith(query.houseLetter ?? "")

const inRange = (query: ScheduleQuery, schedules: ReadonlyArray<PickupSchedule>): ReadonlyArray<PickupSchedule> =>
  Arr.filter(
    Arr.map(schedules, (schedule): PickupSchedule => ({
      ...schedule,
      dates: Arr.filter(schedule.dates, (date) => date >= query.from && date <= query.to)
    })),
    (schedule) => schedule.unresolved !== undefined || Arr.isReadonlyArrayNonEmpty(schedule.dates)
  )

export const makeFake = Effect.fn("Testing.makeFake")(function*(options: {
  readonly id?: string | undefined
  readonly name?: string | undefined
  /** The collector's cache version: change it to see answers stored under another one ignored. */
  readonly cacheVersion?: string | undefined
  readonly entries?: ReadonlyArray<FakeEntry> | undefined
  /** Default: {@link testMunicipality}, served; nothing excluded. */
  readonly coverage?: Collector.Coverage | undefined
  /**
   * With `coverage.unlisted`: a miss is checked against this register for its
   * first entry ({@link Collector.confirmUnlisted}), as a collector whose
   * calendar lists only some addresses does.
   */
  readonly register?: RegisterInterface | undefined
} = {}) {
  const id = options.id ?? "fake"
  const name = options.name ?? "Fake Collector"
  const coverage = options.coverage ?? { served: [testMunicipality], excluded: [] }
  const entries = yield* Ref.make(options.entries ?? sampleEntries)
  const counts = yield* Ref.make({ findAddresses: 0, schedules: 0 })
  const down = yield* Ref.make(Option.none<FailureReason>())

  const guard = (operation: "findAddresses" | "schedules") =>
    Effect.gen(function*() {
      yield* Ref.update(counts, (c) => ({ ...c, [operation]: c[operation] + 1 }))
      const reason = yield* Ref.get(down)
      if (Option.isSome(reason)) {
        return yield* new CollectorUnavailable({ collector: name, ...downAs(reason.value), detail: "switched off by the test" })
      }
    })

  const collector: FakeCollector = {
    id,
    cacheVersion: options.cacheVersion ?? "1",
    name,
    coverage,
    findAddresses: (query) => {
      const find = Effect.gen(function*() {
        yield* guard("findAddresses")
        const found = Arr.filter(Arr.map(yield* Ref.get(entries), (entry) => entry.address), matches(query))
        return Arr.isReadonlyArrayNonEmpty(found) ? found : yield* notFoundFor(query)
      })
      const unlisted = Arr.head(coverage.unlisted ?? [])
      return options.register === undefined || Option.isNone(unlisted)
        ? find
        : confirmUnlisted({ collector: name, unlisted: unlisted.value, register: options.register })(query)(find)
    },
    schedules: (query) =>
      Effect.gen(function*() {
        yield* guard("schedules")
        return Arr.findFirst(yield* Ref.get(entries), (entry) => entry.address.id === query.addressId).pipe(
          Option.map((entry) => inRange(query, entry.schedules)),
          Option.getOrElse((): ReadonlyArray<PickupSchedule> => [])
        )
      }),
    calls: Ref.get(counts),
    setDown: (value, reason = "network") => Ref.set(down, value ? Option.some(reason) : Option.none()),
    setEntries: (value) => Ref.set(entries, value)
  }
  return collector
})

/** The id the sample data uses for `0000ZZ 1`. */
export const sampleAddressId: AddressId = Address.fields.id.make("1000000001")

export interface FakeLocator extends LocatorInterface {
  /** How often the register was asked. */
  readonly calls: Effect.Effect<number>
  /** While down, every lookup fails with a `LocatorUnavailable` of `reason` (default `network`, transient). */
  readonly setDown: (down: boolean, reason?: FailureReason) => Effect.Effect<void>
}

/**
 * An in-memory address register. By default `0000ZZ` lies in
 * {@link testMunicipality} and every other postcode is unknown.
 */
export const makeLocator = Effect.fn("Testing.makeLocator")(function*(
  postCodes: Readonly<Record<string, ReadonlyArray<Municipality.Municipality>>> = { "0000ZZ": [testMunicipality] }
) {
  const calls = yield* Ref.make(0)
  const down = yield* Ref.make(Option.none<FailureReason>())
  const locator: FakeLocator = {
    name: "fake-register",
    municipalities: (postCode) =>
      Effect.gen(function*() {
        yield* Ref.update(calls, (n) => n + 1)
        const reason = yield* Ref.get(down)
        if (Option.isSome(reason)) {
          return yield* new LocatorUnavailable({ locator: "fake-register", ...downAs(reason.value), detail: "switched off by the test" })
        }
        return postCodes[postCode] ?? []
      }),
    calls: Ref.get(calls),
    setDown: (value, reason = "network") => Ref.set(down, value ? Option.some(reason) : Option.none())
  }
  return locator
})

/** The in-memory register as a layer, for tests that do not inspect it. */
export const layerLocator = (
  postCodes?: Readonly<Record<string, ReadonlyArray<Municipality.Municipality>>>
): Layer.Layer<Locator> => Layer.effect(Locator, makeLocator(postCodes))

export interface FakeRegister extends RegisterInterface {
  /** How often the register was asked. */
  readonly calls: Effect.Effect<number>
  /** While down, every lookup fails with a `LocatorUnavailable` of `reason` (default `network`, transient). */
  readonly setDown: (down: boolean, reason?: FailureReason) => Effect.Effect<void>
}

/** `Teststraat` in `Testdorp` ({@link testMunicipality}), under `0000ZZ`: the default {@link makeRegister} lists numbers 1 to 4, `2A` and `4A-2`. */
export const testAddresses: ReadonlyArray<RegisteredAddress> = Arr.map(
  [["1", "", ""], ["2", "", ""], ["2", "A", ""], ["3", "", ""], ["4", "", ""], ["4", "A", "2"]] as const,
  ([houseNumber, houseLetter, addition]) => ({
    houseNumber,
    houseLetter,
    addition,
    street: "Teststraat",
    city: "Testdorp",
    municipality: testMunicipality.code
  })
)

/** An in-memory address register (the BAG, by postcode). By default `0000ZZ` holds {@link testAddresses}. */
export const makeRegister = Effect.fn("Testing.makeRegister")(function*(
  postCodes: Readonly<Record<string, ReadonlyArray<RegisteredAddress>>> = { "0000ZZ": testAddresses }
) {
  const calls = yield* Ref.make(0)
  const down = yield* Ref.make(Option.none<FailureReason>())
  const register: FakeRegister = {
    name: "fake-register",
    addresses: (postCode) =>
      Effect.gen(function*() {
        yield* Ref.update(calls, (n) => n + 1)
        const reason = yield* Ref.get(down)
        if (Option.isSome(reason)) {
          return yield* new LocatorUnavailable({ locator: "fake-register", ...downAs(reason.value), detail: "switched off by the test" })
        }
        return postCodes[postCode] ?? []
      }),
    calls: Ref.get(calls),
    setDown: (value, reason = "network") => Ref.set(down, value ? Option.some(reason) : Option.none())
  }
  return register
})

/** The in-memory address register as a layer. */
export const layerRegister = (
  postCodes?: Readonly<Record<string, ReadonlyArray<RegisteredAddress>>>
): Layer.Layer<AddressRegister> => Layer.effect(AddressRegister, makeRegister(postCodes))

/**
 * One home's verdict after {@link retryFailedOnce}: `outcome` is judged like any other, the second try's when the
 * first failed, and `flaky` is `flaky:<first reason>` when the first try failed and the second did not.
 */
export interface Retried<O extends string> {
  readonly outcome: O
  readonly flaky: Option.Option<`flaky:${string}`>
}

/**
 * For live checks: asks once more when a lookup failed. A failure that doesn't repeat is reported as `flaky` without
 * failing the check, and the second answer is the home's outcome, judged like any other: a home that timed out and
 * then shows other days, resolves at another collector, is not found or has no days counts as exactly that, never
 * only as flaky. A failure that repeats stays `failed:<reason>` (the second's). A real change upstream (new markup, a
 * new field) fails both times, a one-off bad answer doesn't. The second ask waits `wait` (2 seconds unless a
 * provider's pace asks for more). Count with {@link outcomesOf} and {@link flakyOf}: each home once.
 */
export const retryFailedOnce = <O extends string, R>(
  attempt: Effect.Effect<O, never, R>,
  wait: Duration.Input = "2 seconds"
): Effect.Effect<Retried<O>, never, R> =>
  Effect.flatMap(attempt, (first): Effect.Effect<Retried<O>, never, R> =>
    first.startsWith("failed:")
      ? Effect.map(Effect.delay(attempt, wait), (second): Retried<O> => ({
        outcome: second,
        flaky: second.startsWith("failed:") ? Option.none() : Option.some<`flaky:${string}`>(`flaky:${first.slice("failed:".length)}`)
      }))
      : Effect.succeed({ outcome: first, flaky: Option.none() }))

/** Each home's judged outcome, in order (see {@link retryFailedOnce}). */
export const outcomesOf = <O extends string>(retried: ReadonlyArray<Retried<O>>): Array<O> => Arr.map(retried, (r) => r.outcome)

/** The homes whose first try failed and second answered, as `flaky:<first reason>`, in order (see {@link retryFailedOnce}). */
export const flakyOf = (retried: ReadonlyArray<Retried<string>>): Array<`flaky:${string}`> => Arr.getSomes(Arr.map(retried, (r) => r.flaky))

/**
 * For live checks: whether Kliko shows exactly the days a collector publishes,
 * as `same` or `differs:<n> missing, <n> extra`. Counts only, so neither the
 * address nor its days end up in a log.
 */
export const compareDays = (published: ReadonlyArray<string>, shown: ReadonlyArray<string>): string => {
  const missing = Arr.difference(published, shown).length
  const extra = Arr.difference(shown, published).length
  return missing === 0 && extra === 0 ? "same" : `differs:${missing} missing, ${extra} extra`
}

/** A window with neither a first nor a last day: a collector that answers for the foreseeable future. */
const always: Collector.Window = { firstDay: Option.none(), lastDay: Option.none() }

/**
 * For live checks: the window the collector that answered `at` has in its
 * municipality, read from the calendar's registry (`starts`, `handovers`).
 */
export const windowAt = (collectors: ReadonlyArray<CollectorInfo>, at: Located): Collector.Window =>
  Option.match(Arr.findFirst(collectors, (c) => c.id === at.collector.id), {
    onNone: () => always,
    onSome: (collector) => windowOf(collector.coverage, at.municipality)
  })

/**
 * For the nightly summary: the starts whose first day has passed (from the day
 * after it, so the switch day itself never races the run), as
 * "<municipality> (<firstDay>)". They are reported as switched, never due: a
 * `starts` entry (and the previous collector's handover) stays after its date,
 * because it is what keeps a past day before the switch a gap. Without it, a
 * question about such a day would be answered by the new collector, as "no
 * pickups" when it lists nothing then, or with days it never collected.
 */
export const startsPassed = (collectors: ReadonlyArray<CollectorInfo>, today: PlainDate.PlainDate): ReadonlyArray<string> =>
  Arr.flatMap(collectors, (c) =>
    Arr.map(
      Arr.filter(c.coverage.starts ?? [], (start) => start.firstDay < today),
      (start) => `${start.municipality.name} (${start.firstDay})`
    ))

/**
 * For live checks: the day a home's last regular pickup must come after for
 * its calendar to count as running ahead. In December, next year must be
 * published: a pickup after January. The rest of the year the calendar must
 * still run two weeks out, so January isn't "this year only".
 *
 * A dated window moves the bar. A collector that starts later is held to two
 * weeks past its first day at least, since Kliko shows none of its days
 * before. One that hands over is held to its own calendar, never past two
 * weeks before its last day: Kliko shows nothing past that day, the next
 * collector's year is not its own, and a window under two weeks would fail
 * homes whose next collection falls just outside it.
 */
export const reach = (today: PlainDate.PlainDate, window: Collector.Window = always): PlainDate.PlainDate => {
  const twoWeeks = PlainDate.addDays(today, 14)
  const { month, year } = PlainDate.toParts(today)
  const base = month === 12 ? Option.getOrElse(PlainDate.fromParts({ year: year + 1, month: 1, day: 31 }), () => twoWeeks) : twoWeeks
  const started = Option.match(window.firstDay, {
    onNone: () => base,
    onSome: (first) => (PlainDate.addDays(first, 14) > base ? PlainDate.addDays(first, 14) : base)
  })
  return Option.match(window.lastDay, {
    onNone: () => started,
    onSome: (last) => (PlainDate.addDays(last, -14) < started ? PlainDate.addDays(last, -14) : started)
  })
}

/**
 * For live checks: the first day to read a home's regular pickups from, as far
 * back as the Calendar itself looks. Read from today only, a home whose bins
 * all stop before next year looks like a home without bins once its last
 * pickup has passed, and the check would excuse the homes it is there to find.
 */
export const lookBack = (today: PlainDate.PlainDate): PlainDate.PlainDate => PlainDate.addDays(today, -LOOKBACK_DAYS)

/**
 * For live checks: what a home's regular pickups since {@link lookBack} say
 * about its calendar. `noSchedule` is a home without bins of its own;
 * `thisYearOnly` has or just had pickups, but none past {@link reach}.
 *
 * Two limits. In a handover's last fortnight the bar is before today, so a
 * home passes on a pickup just behind it: its next may be the next
 * collector's. And a home whose collection really ended counts as
 * `thisYearOnly` until its last pickup is {@link lookBack} days ago.
 */
export const calendarOf = (
  regular: ReadonlyArray<{ readonly date: PlainDate.PlainDate }>,
  today: PlainDate.PlainDate,
  window: Collector.Window = always
): "nextYear" | "thisYearOnly" | "noSchedule" => {
  if (regular.length === 0) return "noSchedule"
  const bar = reach(today, window)
  return Arr.some(regular, (p) => p.date > bar) ? "nextYear" : "thisYearOnly"
}

/** Collections that come once a season (Christmas trees), whose end in one year says nothing about the next. */
const isSeasonal = (type: PickupType.PickupType): boolean =>
  PickupType.PickupType.guards.Tree(type) || /kerst/i.test(PickupType.key(type))

/**
 * For live checks, a report and never a verdict: the kerbside collections of one home that stop while another
 * goes on. A type stops when it has days on or before {@link reach} (from {@link lookBack} on, as the live
 * checks read them) and none in the year after that bar, while another kerbside type has a day in it: Ermelo's
 * paper in 2027 (expected: Omrin leaves it out and Kliko says so), or two types merged into one (Assen's GREY and
 * PACKAGES into GREY_PACKAGES, expected too). A collection can end for good reasons (a municipality stops it), so this only
 * counts. Seasonal collections (Christmas trees) and anything not at the door are never counted, and a home
 * whose every collection ends counts nothing here (that is {@link calendarOf}'s `thisYearOnly`), nor does a
 * window that ends within eight weeks of the bar (a handover's last weeks). Pass the days
 * through at least a year from today; the live checks ask 400 days ahead.
 */
export const stoppedTypes = (
  pickups: ReadonlyArray<{ readonly date: PlainDate.PlainDate; readonly type: PickupType.PickupType }>,
  today: PlainDate.PlainDate,
  window: Collector.Window = always
): ReadonlyArray<string> => {
  const bar = reach(today, window)
  const yearOn = PlainDate.addDays(today, 366)
  const end = Option.match(window.lastDay, { onNone: () => yearOn, onSome: (last) => (last < yearOn ? last : yearOn) })
  // Too short a stretch to tell (a handover's last weeks): a four-weekly round may simply fall outside it.
  if (PlainDate.daysBetween(bar, end) < 56) return []
  const kerbside = Arr.filter(pickups, (p) => PickupType.isKerbside(p.type) && !PickupType.isUnverified(p.type) && !isSeasonal(p.type))
  const byType = Arr.groupBy(kerbside, (p) => PickupType.key(p.type))
  const goesOn = (days: ReadonlyArray<{ readonly date: PlainDate.PlainDate }>) => Arr.some(days, (p) => bar < p.date && p.date <= end)
  const going = Object.keys(byType).filter((key) => goesOn(byType[key] ?? []))
  if (going.length === 0) return []
  return Arr.sort(Object.keys(byType).filter((key) => !going.includes(key) && Arr.some(byType[key] ?? [], (p) => p.date <= bar)), Order.String)
}

/** For live checks: {@link stoppedTypes} of every sampled home, counted per type (`{ PACKAGES: 3 }`) for the counts line. */
export const countStopped = (homes: ReadonlyArray<ReadonlyArray<string>>): Readonly<Record<string, number>> => {
  const none: Readonly<Record<string, number>> = {}
  return Arr.reduce(Arr.flatten(homes), none, (counts, key) => ({ ...counts, [key]: (counts[key] ?? 0) + 1 }))
}

/** For live checks: whether the window starts after `today`, so the Calendar does not route there yet. */
export const startsLater = (window: Collector.Window, today: PlainDate.PlainDate): boolean =>
  Option.match(window.firstDay, { onNone: () => false, onSome: (first) => today < first })

/** For live checks: the first day to compare a home's days from: today, or the collector's first day if later. */
export const firstAsked = (window: Collector.Window, today: PlainDate.PlainDate): PlainDate.PlainDate =>
  Option.match(window.firstDay, { onNone: () => today, onSome: (first) => (today < first ? first : today) })

