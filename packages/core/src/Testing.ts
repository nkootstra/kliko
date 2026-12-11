/**
 * An in-memory {@link WasteCollector} for tests: it serves the addresses and
 * schedules you give it, counts every call, and can be switched into an
 * outage. It matches the house letter as a prefix, as real providers do, so
 * unit selection and ambiguity are exercised for real.
 *
 * The sample data uses postcode `0000ZZ`, which no Dutch address has (real
 * postcodes start at 1000), so no real address is ever involved.
 */
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import { Address, type AddressId, type AddressQuery } from "./Address.ts"
import { notFoundFor, type ScheduleQuery, type WasteCollector } from "./Collector.ts"
import { CollectorUnavailable } from "./errors.ts"
import type { PickupSchedule } from "./PickupSchedule.ts"
import * as PickupType from "./PickupType.ts"
import * as PlainDate from "./PlainDate.ts"

export interface FakeEntry {
  readonly address: Address
  readonly schedules: ReadonlyArray<PickupSchedule>
}

export interface FakeCollector extends WasteCollector {
  /** How often each operation reached this collector. */
  readonly calls: Effect.Effect<{ readonly findAddresses: number; readonly schedules: number }>
  /** While down, every call fails with a transient `CollectorUnavailable`. */
  readonly setDown: (down: boolean) => Effect.Effect<void>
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

const testAddress = (id: string, houseNumber: string, houseLetter: string | null, addition: string | null) =>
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
      type: schedule.type,
      dates: Arr.filter(schedule.dates, (date) => date >= query.from && date <= query.to)
    })),
    (schedule) => Arr.isReadonlyArrayNonEmpty(schedule.dates)
  )

export const makeFake = Effect.fn("Testing.makeFake")(function*(options: {
  readonly id?: string | undefined
  readonly name?: string | undefined
  readonly entries?: ReadonlyArray<FakeEntry> | undefined
} = {}) {
  const id = options.id ?? "fake"
  const name = options.name ?? "Fake Collector"
  const entries = options.entries ?? sampleEntries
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
    findAddresses: (query) =>
      Effect.gen(function*() {
        yield* guard("findAddresses")
        const found = Arr.filter(Arr.map(entries, (entry) => entry.address), matches(query))
        return Arr.isReadonlyArrayNonEmpty(found) ? found : yield* notFoundFor(query)
      }),
    schedules: (query) =>
      Effect.gen(function*() {
        yield* guard("schedules")
        return Arr.findFirst(entries, (entry) => entry.address.id === query.addressId).pipe(
          Option.map((entry) => inRange(query, entry.schedules)),
          Option.getOrElse((): ReadonlyArray<PickupSchedule> => [])
        )
      }),
    calls: Ref.get(counts),
    setDown: (value) => Ref.set(down, value)
  }
  return collector
})

/** The id the sample data uses for `0000ZZ 1`. */
export const sampleAddressId: AddressId = Address.fields.id.make("1000000001")
