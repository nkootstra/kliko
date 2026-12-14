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
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import { Address, type AddressId, type AddressQuery } from "./Address.ts"
import { AddressRegister, type Interface as RegisterInterface, type RegisteredAddress } from "./AddressRegister.ts"
import type { CollectorInfo, Located } from "./Calendar.ts"
import type * as Collector from "./Collector.ts"
import { notFoundFor, type ScheduleQuery, type WasteCollector, windowOf } from "./Collector.ts"
import { CollectorUnavailable, LocatorUnavailable } from "./errors.ts"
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
  /** While down, every call fails with a transient `CollectorUnavailable`. */
  readonly setDown: (down: boolean) => Effect.Effect<void>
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
  readonly entries?: ReadonlyArray<FakeEntry> | undefined
  /** Default: {@link testMunicipality}, served; nothing excluded. */
  readonly coverage?: Collector.Coverage | undefined
} = {}) {
  const id = options.id ?? "fake"
  const name = options.name ?? "Fake Collector"
  const coverage = options.coverage ?? { served: [testMunicipality], excluded: [] }
  const entries = yield* Ref.make(options.entries ?? sampleEntries)
  const counts = yield* Ref.make({ findAddresses: 0, schedules: 0 })
  const down = yield* Ref.make(false)

  const guard = (operation: "findAddresses" | "schedules") =>
    Effect.gen(function*() {
      yield* Ref.update(counts, (c) => ({ ...c, [operation]: c[operation] + 1 }))
      if (yield* Ref.get(down)) {
        return yield* new CollectorUnavailable({ collector: name, transient: true, detail: "switched off by the test" })
      }
    })

  const collector: FakeCollector = {
    id,
    name,
    coverage,
    findAddresses: (query) =>
      Effect.gen(function*() {
        yield* guard("findAddresses")
        const found = Arr.filter(Arr.map(yield* Ref.get(entries), (entry) => entry.address), matches(query))
        return Arr.isReadonlyArrayNonEmpty(found) ? found : yield* notFoundFor(query)
      }),
    schedules: (query) =>
      Effect.gen(function*() {
        yield* guard("schedules")
        return Arr.findFirst(yield* Ref.get(entries), (entry) => entry.address.id === query.addressId).pipe(
          Option.map((entry) => inRange(query, entry.schedules)),
          Option.getOrElse((): ReadonlyArray<PickupSchedule> => [])
        )
      }),
    calls: Ref.get(counts),
    setDown: (value) => Ref.set(down, value),
    setEntries: (value) => Ref.set(entries, value)
  }
  return collector
})

/** The id the sample data uses for `0000ZZ 1`. */
export const sampleAddressId: AddressId = Address.fields.id.make("1000000001")

export interface FakeLocator extends LocatorInterface {
  /** How often the register was asked. */
  readonly calls: Effect.Effect<number>
  /** While down, every lookup fails with a transient `LocatorUnavailable`. */
  readonly setDown: (down: boolean) => Effect.Effect<void>
}

/**
 * An in-memory address register. By default `0000ZZ` lies in
 * {@link testMunicipality} and every other postcode is unknown.
 */
export const makeLocator = Effect.fn("Testing.makeLocator")(function*(
  postCodes: Readonly<Record<string, ReadonlyArray<Municipality.Municipality>>> = { "0000ZZ": [testMunicipality] }
) {
  const calls = yield* Ref.make(0)
  const down = yield* Ref.make(false)
  const locator: FakeLocator = {
    name: "fake-register",
    municipalities: (postCode) =>
      Effect.gen(function*() {
        yield* Ref.update(calls, (n) => n + 1)
        if (yield* Ref.get(down)) {
          return yield* new LocatorUnavailable({ locator: "fake-register", transient: true, detail: "switched off by the test" })
        }
        return postCodes[postCode] ?? []
      }),
    calls: Ref.get(calls),
    setDown: (value) => Ref.set(down, value)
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
  /** While down, every lookup fails with a transient `LocatorUnavailable`. */
  readonly setDown: (down: boolean) => Effect.Effect<void>
}

/** `Teststraat` in `Testdorp`, under `0000ZZ`: the default {@link makeRegister} lists numbers 1 to 4, `2A` and `4A-2`. */
export const testAddresses: ReadonlyArray<RegisteredAddress> = Arr.map(
  [["1", "", ""], ["2", "", ""], ["2", "A", ""], ["3", "", ""], ["4", "", ""], ["4", "A", "2"]] as const,
  ([houseNumber, houseLetter, addition]) => ({ houseNumber, houseLetter, addition, street: "Teststraat", city: "Testdorp" })
)

/** An in-memory address register (the BAG, by postcode). By default `0000ZZ` holds {@link testAddresses}. */
export const makeRegister = Effect.fn("Testing.makeRegister")(function*(
  postCodes: Readonly<Record<string, ReadonlyArray<RegisteredAddress>>> = { "0000ZZ": testAddresses }
) {
  const calls = yield* Ref.make(0)
  const down = yield* Ref.make(false)
  const register: FakeRegister = {
    name: "fake-register",
    addresses: (postCode) =>
      Effect.gen(function*() {
        yield* Ref.update(calls, (n) => n + 1)
        if (yield* Ref.get(down)) {
          return yield* new LocatorUnavailable({ locator: "fake-register", transient: true, detail: "switched off by the test" })
        }
        return postCodes[postCode] ?? []
      }),
    calls: Ref.get(calls),
    setDown: (value) => Ref.set(down, value)
  }
  return register
})

/** The in-memory address register as a layer. */
export const layerRegister = (
  postCodes?: Readonly<Record<string, ReadonlyArray<RegisteredAddress>>>
): Layer.Layer<AddressRegister> => Layer.effect(AddressRegister, makeRegister(postCodes))

/**
 * For live checks: asks once more when a lookup failed. A failure that doesn't
 * repeat comes back as `flaky:<reason>`, to count and report without failing the
 * check; one that repeats stays `failed:<reason>`. A real change upstream (new
 * markup, a new field) fails both times, a one-off bad answer doesn't.
 */
export const retryFailedOnce = <O extends string, R>(
  attempt: Effect.Effect<O, never, R>
): Effect.Effect<O | `flaky:${string}`, never, R> =>
  Effect.flatMap(attempt, (first): Effect.Effect<O | `flaky:${string}`, never, R> =>
    first.startsWith("failed:")
      ? Effect.map(Effect.delay(attempt, "2 seconds"), (second): O | `flaky:${string}` =>
        second.startsWith("failed:") ? second : `flaky:${first.slice("failed:".length)}`)
      : Effect.succeed(first))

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
 * For the nightly "due" check: the starts whose first day has come, as
 * "<municipality> (<firstDay>)". Once a collector has started, its `starts`
 * entry (and the previous collector's handover with its served municipality)
 * should come out, so the coverage list stops saying "from <day>".
 */
export const startsDue = (collectors: ReadonlyArray<CollectorInfo>, today: PlainDate.PlainDate): ReadonlyArray<string> =>
  Arr.flatMap(collectors, (c) =>
    Arr.map(
      Arr.filter(c.coverage.starts ?? [], (start) => start.firstDay <= today),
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

/** For live checks: whether the window starts after `today`, so the Calendar does not route there yet. */
export const startsLater = (window: Collector.Window, today: PlainDate.PlainDate): boolean =>
  Option.match(window.firstDay, { onNone: () => false, onSome: (first) => today < first })

/** For live checks: the first day to compare a home's days from: today, or the collector's first day if later. */
export const firstAsked = (window: Collector.Window, today: PlainDate.PlainDate): PlainDate.PlainDate =>
  Option.match(window.firstDay, { onNone: () => today, onSome: (first) => (today < first ? first : today) })

/**
 * For live checks: the collectors as they will route a municipality on the
 * first day of the collector that starts there, so its entry is checked
 * before that day, through the real `Calendar`. That collector serves it with
 * no start; every other collector drops it (served, handovers, starts), so an
 * address there reaches the new collector and nothing else. Pair it with
 * {@link firstAsked} over the unpreviewed window, so no day before the first
 * day is compared.
 */
export const preview = <C extends WasteCollector>(
  collectors: Arr.NonEmptyReadonlyArray<C>,
  municipality: Pick<Municipality.Municipality, "code">
): Arr.NonEmptyReadonlyArray<C> => {
  const here = (m: { readonly municipality: Pick<Municipality.Municipality, "code"> }) =>
    m.municipality.code === municipality.code
  const starts = (c: C) => Arr.some(c.coverage.starts ?? [], here)
  return Arr.map(collectors, (c): C => ({
    ...c,
    coverage: starts(c)
      ? { ...c.coverage, starts: Arr.filter(c.coverage.starts ?? [], (s) => !here(s)) }
      : {
        ...c.coverage,
        served: Arr.filter(c.coverage.served, (m) => m.code !== municipality.code),
        handovers: Arr.filter(c.coverage.handovers ?? [], (h) => !here(h)),
        starts: Arr.filter(c.coverage.starts ?? [], (s) => !here(s))
      }
  }))
}
