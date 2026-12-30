/**
 * The contract a waste collection provider implements. It is deliberately
 * small: find the addresses a query can mean, and list pickup schedules for
 * one of them. Everything else (unit selection, "next pickup", caching,
 * routing between providers) is built once on top, in `Calendar`.
 *
 * Adding a provider means writing a package that turns its API into a
 * `WasteCollector` and registering it (see `Calendar.layer`).
 *
 * A collector also says where it answers (`coverage`). The `Calendar` only
 * sends an address to a collector that serves its municipality, so coverage
 * is an allowlist: a municipality is listed once its addresses and schedules
 * have been checked against the live provider.
 */
import * as Arr from "effect/Array"
import type * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Predicate from "effect/Predicate"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"
import type { Address, AddressId, AddressQuery } from "./Address.ts"
import { exactMatch, type Interface as Register, type RegisteredAddress } from "./AddressRegister.ts"
import { AddressNotFound, AmbiguousAddress, CollectorUnavailable, NotListed } from "./errors.ts"
import type { Exclusion, Municipality, PendingStart, TreeDayOnly, Uncarried, Unlisted } from "./Municipality.ts"
import type { PickupSchedule } from "./PickupSchedule.ts"
import type { PlainDate } from "./PlainDate.ts"

/** A date range for one address. Both ends are inclusive and `from <= to`. */
export interface ScheduleQuery {
  readonly addressId: AddressId
  readonly from: PlainDate
  readonly to: PlainDate
  /**
   * The served municipality the `Calendar` found the address under, for a collector whose calendar it reads
   * differently in one of the municipalities it serves (Ximmio's `leftOut`). Never part of a cache key: an address
   * id is found under one municipality only. Absent when the collector is asked outside the `Calendar`.
   */
  readonly municipality?: Municipality
}

/**
 * A served municipality the collector hands over to another on a known date
 * (a contract ends). Its pickups after `lastDay` are never shown: the old
 * collector's calendar for those days is not the one residents will get. The
 * `Calendar` answers those days from the next collector when it is in Kliko,
 * and reports them as a gap otherwise.
 */
export interface Handover {
  readonly municipality: Municipality
  /** The last day this collector collects there. */
  readonly lastDay: PlainDate
  /** Who collects from the day after, as residents know them. */
  readonly to: string
  /**
   * The same collector goes on collecting: only the calendar Kliko reads moves to `to`'s (a municipality moving
   * its calendar to a host of its own). Answers then never announce a new collector.
   */
  readonly sameCollector?: true | undefined
}

/**
 * A served municipality the collector takes over on a known date (a contract
 * starts). Its pickups before `firstDay` are never shown. When another
 * collector in Kliko serves the municipality until then, that one hands it
 * over with `lastDay` the day before, and each day is answered by the one
 * whose window holds it. Otherwise addresses there resolve to this collector
 * before its first day too, and the days before it are reported as a gap.
 */
export interface Start {
  readonly municipality: Municipality
  /** The first day this collector collects there. */
  readonly firstDay: PlainDate
  /**
   * Who collects until then and where residents find its calendar, when no
   * collector in Kliko does (a switch from no collector). Answers before
   * `firstDay` point there. Refused when another collector in Kliko hands the
   * municipality over: that one answers until then.
   */
  readonly previous?: Previous | undefined
}

/** A collector outside Kliko, as residents know it, and its own calendar. */
export interface Previous {
  readonly collector: string
  /** Where residents find its calendar, e.g. `https://example.nl/afvalkalender`. */
  readonly website: string
  /**
   * Set when the collector stays and only its calendar moves on the first day: the calendar residents use until
   * then, as they know it (e.g. "Best's 2026 calendar on MijnAfvalwijzer").
   */
  readonly calendar?: string | undefined
}

/**
 * The days a collector answers for one municipality, both ends inclusive:
 * from its `firstDay` (none: since always) through its `lastDay` (none: for
 * the foreseeable future).
 */
export interface Window {
  readonly firstDay: Option.Option<PlainDate>
  readonly lastDay: Option.Option<PlainDate>
}

/** Where a collector answers. */
export interface Coverage {
  /** Municipalities whose addresses this collector answers for. */
  readonly served: ReadonlyArray<Municipality>
  /**
   * Municipalities this collector works in but Kliko leaves out on purpose,
   * with the reason people are told (e.g. the schedule is only a PDF).
   */
  readonly excluded: ReadonlyArray<Exclusion>
  /** Served municipalities this collector stops serving on a known date. */
  readonly handovers?: ReadonlyArray<Handover> | undefined
  /** Served municipalities this collector starts serving on a known date. */
  readonly starts?: ReadonlyArray<Start> | undefined
  /**
   * Served municipalities whose calendar lists only some addresses (the
   * owner's decision): a real address it does not list is `NotListed` there.
   * Anywhere else a collector's `NotListed` is answered as `AddressNotFound`.
   */
  readonly unlisted?: ReadonlyArray<Unlisted> | undefined
  /**
   * Served municipalities whose calendar does not carry some collections at all (the owner's decision): their
   * note goes with every answer for a home there without a day of those types. Read when the question is
   * answered, never stored.
   */
  readonly uncarried?: ReadonlyArray<Uncarried> | undefined
  /**
   * Served municipalities whose calendar may list only a Christmas-tree day ahead for a home (the owner's decision,
   * {@link TreeDayOnly}): decided when the question is answered, from the home's known calendar from today to a year
   * ahead, never from the asked range and never stored.
   */
  readonly treeDayOnly?: ReadonlyArray<TreeDayOnly> | undefined
}

/** The days a collector answers for a municipality: its `starts` and `handovers` entries for it. */
export const windowOf = (coverage: Coverage, municipality: Pick<Municipality, "code">): Window => ({
  firstDay: Option.map(
    Arr.findFirst(coverage.starts ?? [], (s) => s.municipality.code === municipality.code),
    (s) => s.firstDay
  ),
  lastDay: Option.map(
    Arr.findFirst(coverage.handovers ?? [], (h) => h.municipality.code === municipality.code),
    (h) => h.lastDay
  )
})

/** Whether a day falls within the window. */
export const isWithin = (window: Window, day: PlainDate): boolean =>
  Option.match(window.firstDay, { onNone: () => true, onSome: (first) => first <= day }) &&
  Option.match(window.lastDay, { onNone: () => true, onSome: (last) => day <= last })

export interface WasteCollector {
  /** Stable machine id, e.g. `twentemilieu`. Part of every cache key, so never change it. */
  readonly id: string
  /**
   * What the collector's answers depend on besides the upstream data: its SDK's revision and its registry entry
   * (see {@link cacheVersion}). Part of every cache key of this collector, so an answer stored under other rules
   * (another code table, put-out rule or address id format) is never read again, fresh or stale.
   */
  readonly cacheVersion: string
  /** Display name, e.g. `Twente Milieu`. */
  readonly name: string
  /** Where this collector answers. */
  readonly coverage: Coverage
  /**
   * The credit the data's licence asks for, shown with every answer from this
   * collector (e.g. a CC BY source line). Absent for collectors that need none.
   */
  readonly attribution?: string
  /**
   * How long the `ResponseCache` believes a schedule answer with no pickup at all (no dated and no unresolved
   * schedule), when that must be shorter than its usual freshness: for a collector whose empty answer can also be
   * an outage that looks like a success. Such an answer is then never served stale during an outage either.
   * Absent: an empty answer is cached like any other.
   */
  readonly emptyScheduleFresh?: Duration.Duration
  /**
   * For a collector that keeps no history across New Year (it lists days from today, or this year and next only):
   * in January in Amsterdam, an address with no day at all is answered as one collection Kliko cannot date
   * (`empty_in_january`: "Kliko does not know, check with your collector"), never as a home without kerbside
   * pickups, since its calendar may simply not be published yet (the owner's decision of 23 December 2026). The Calendar decides it when the
   * question is answered, from the clock, so the cache stores the collector's answer as given. Outside January,
   * and for an address with any day, nothing changes. Absent: an empty calendar is read as it is all year.
   */
  readonly emptyInJanuary?: true
  /**
   * Every address the query can mean: the building and, when the query omits
   * them, its units. Never an empty success: no match is `AddressNotFound`,
   * or `NotListed` for a real address in a municipality of `coverage.unlisted`
   * (see {@link confirmUnlisted}).
   */
  readonly findAddresses: (
    query: AddressQuery
  ) => Effect.Effect<Arr.NonEmptyReadonlyArray<Address>, AddressNotFound | NotListed | CollectorUnavailable>
  /** Pickups for one address, grouped by type. An unknown id may yield an empty list. */
  readonly schedules: (query: ScheduleQuery) => Effect.Effect<ReadonlyArray<PickupSchedule>, CollectorUnavailable>
}

/** A start as answers carry it: the day, and who collects until then when the registry names it. */
export const pendingOf = (start: Start): PendingStart =>
  start.previous === undefined
    ? { firstDay: start.firstDay }
    : {
      firstDay: start.firstDay,
      previous: {
        collector: start.previous.collector,
        website: start.previous.website,
        ...(start.previous.calendar === undefined ? {} : { calendar: start.previous.calendar })
      }
    }

/**
 * Registry fields left out of {@link cacheVersion}: the `Calendar` reads them above the cache (routing, windows,
 * credit) or they name the collector in errors and notes, which are never stored. Every other field, one added
 * later included, is part of it. One exception is bounded: some SDKs answer "not found" for an address outside
 * `served` (Opzet, ROVA, Circulus, Reinis), and that "not found" is stored, but only for an hour and never served
 * stale, so leaving `served` out delays a newly served municipality by at most an hour instead of turning every
 * admission into a cold cache for the whole collector. BurgerPortaal answers such an address `outOfArea`, which
 * is never stored.
 */
export const NOT_IN_ANSWERS: ReadonlyArray<string> = [
  "served",
  "excluded",
  "handovers",
  "starts",
  "upcoming",
  "sources",
  "verifiedAt",
  "website",
  "name",
  "attribution",
  "uncarried",
  "treeDayOnly"
]

const byKey = Order.mapInput(Order.String, ([key]: readonly [string, unknown]) => key)

/** The same JSON value with every object's keys in one order, so reordering a registry entry changes nothing. */
const canonical = (value: unknown): unknown =>
  Arr.isArray(value)
    ? Arr.map(value, canonical)
    : Predicate.isObject(value)
    ? Record.fromEntries(Arr.map(Arr.sort(Object.entries(value), byKey), ([key, inner]) => [key, canonical(inner)]))
    : value

/**
 * A collector's {@link WasteCollector.cacheVersion}: its SDK's `revision` (bumped when the SDK's own reading of
 * the upstream changes) and its registry `entry` encoded with the entry's own schema, keys sorted, without the
 * fields no stored answer depends on. The entry was decoded with the same schema, so encoding it cannot fail.
 */
export const cacheVersion = <S extends Schema.ConstraintEncoder<unknown>>(
  revision: number,
  schema: S,
  entry: S["Type"]
): string => {
  const encoded = Schema.encodeSync(schema)(entry)
  const kept = Predicate.isObject(encoded)
    ? Record.filter(encoded, (_, key) => !Arr.contains(NOT_IN_ANSWERS, key))
    : encoded
  return `${revision}:${Schema.encodeSync(Schema.fromJsonString(Schema.Unknown))(canonical(kept))}`
}

/**
 * The collector switched off: every municipality it served is answered as
 * left out, with `reason`, so routing never reaches it and nothing is asked
 * upstream (nor read from the cache, which sits behind routing). Handovers and
 * starts go too: there is nothing left to hand over or take over. Its own exclusions stay. If it is
 * asked anyway (a bug), it refuses rather than answer.
 */
export const withdraw = (collector: WasteCollector, reason: string): WasteCollector => {
  const refused = new CollectorUnavailable({ collector: collector.name, transient: false, reason: "switchedOff", detail: "switched off in Kliko's configuration" })
  return {
    id: collector.id,
    cacheVersion: collector.cacheVersion,
    name: collector.name,
    coverage: {
      served: [],
      excluded: [
        // A start keeps its day and who collects until then, so the answer never says the collector collects
        // there before it.
        ...Arr.map(collector.coverage.served, (municipality): Exclusion =>
          Option.match(Arr.findFirst(collector.coverage.starts ?? [], (s) => s.municipality.code === municipality.code), {
            onNone: () => ({ municipality, reason }),
            onSome: (start) => ({ municipality, reason, starts: pendingOf(start) })
          })),
        ...collector.coverage.excluded
      ]
    },
    findAddresses: () => Effect.fail(refused),
    schedules: () => Effect.fail(refused)
  }
}

/** The `AddressNotFound` for a query. */
export const notFoundFor = (query: AddressQuery): AddressNotFound =>
  new AddressNotFound({
    postCode: query.postCode,
    houseNumber: query.houseNumber,
    ...(query.houseLetter === undefined ? {} : { houseLetter: query.houseLetter }),
    ...(query.addition === undefined ? {} : { addition: query.addition })
  })

const isUnit = (query: AddressQuery): boolean =>
  (query.houseLetter !== undefined && query.houseLetter !== "") || (query.addition !== undefined && query.addition !== "")

/**
 * The `NotListed` for a query: the collector's reasons for a municipality where its calendar lists only some
 * addresses, or for a unit its `unitReason` where it has one.
 */
export const notListedFor = (query: AddressQuery, collector: string, unlisted: Unlisted): NotListed => {
  const asUnit = isUnit(query) && unlisted.unitReason !== undefined
  return new NotListed({
    postCode: query.postCode,
    houseNumber: query.houseNumber,
    ...(query.houseLetter === undefined ? {} : { houseLetter: query.houseLetter }),
    ...(query.addition === undefined ? {} : { addition: query.addition }),
    municipality: unlisted.municipality.name,
    collector,
    reason: asUnit && unlisted.unitReason !== undefined ? unlisted.unitReason : unlisted.reason,
    ...(asUnit ? { unit: true } : {})
  })
}

/**
 * For a collector whose calendar lists only some addresses in a municipality
 * (`unlisted`): a miss is checked against the national address register, by
 * postcode only. The exact address (number, letter and addition, none dropped)
 * is `NotListed`, with the collector's reasons, but only when the register
 * places it in the municipality the collector lists partly: a postcode can
 * cross a border, and an address over it is never said to lie in this one.
 * One the register lacks, or places in another municipality, stays
 * `AddressNotFound`; a register outage is `CollectorUnavailable`, never a
 * guess either way. Anything else passes through.
 */
export const confirmUnlisted = (options: {
  readonly collector: string
  readonly unlisted: Unlisted
  readonly register: Register
}) =>
(query: AddressQuery) =>
<A, R>(
  find: Effect.Effect<A, AddressNotFound | CollectorUnavailable, R>
): Effect.Effect<A, AddressNotFound | NotListed | CollectorUnavailable, R> => {
  const missedOrUnlisted = (
    missed: AddressNotFound,
    listed: ReadonlyArray<RegisteredAddress>
  ): Effect.Effect<never, AddressNotFound | NotListed> =>
    Option.exists(exactMatch(listed, query), (found) => found.municipality === options.unlisted.municipality.code)
      ? Effect.fail(notListedFor(query, options.collector, options.unlisted))
      : Effect.fail(missed)
  return find.pipe(
    Effect.catchTag("AddressNotFound", (missed) =>
      options.register.addresses(query.postCode).pipe(
        Effect.mapError((down) =>
          new CollectorUnavailable({
            collector: options.collector,
            transient: down.transient,
            reason: down.reason,
            detail: `address register: ${down.detail}`
          })),
        Effect.flatMap((listed) => missedOrUnlisted(missed, listed))
      ))
  )
}

const suffix = (address: Address): string =>
  `${address.houseNumber}${address.houseLetter ?? ""}${address.addition === null ? "" : `-${address.addition}`}`

/**
 * Picks the address a query means from a collector's candidates: the one
 * whose letter and addition match exactly. Without an exact match a single
 * candidate is accepted when it carries the letter the query named (none
 * named: any) and the query named no addition; several are
 * {@link AmbiguousAddress}. A named letter or addition is never dropped:
 * `1C` is never answered with `1`, another household.
 */
export const selectAddress = (
  query: AddressQuery,
  candidates: Arr.NonEmptyReadonlyArray<Address>
): Effect.Effect<Address, AddressNotFound | AmbiguousAddress> => {
  const letter = query.houseLetter ?? null
  const addition = query.addition ?? null
  const sameLetter = letter === null ? candidates : Arr.filter(candidates, (c) => c.houseLetter === letter)
  return Arr.findFirst(sameLetter, (candidate) => candidate.houseLetter === letter && candidate.addition === addition)
    .pipe(
      Option.match({
        onSome: Effect.succeed,
        onNone: () =>
          addition !== null || !Arr.isReadonlyArrayNonEmpty(sameLetter)
            ? Effect.fail(notFoundFor(query))
            : Arr.isReadonlyArrayNonEmpty(Arr.drop(sameLetter, 1))
            ? Effect.fail(
              new AmbiguousAddress({
                postCode: query.postCode,
                houseNumber: query.houseNumber,
                candidates: Arr.map(sameLetter, suffix)
              })
            )
            : Effect.succeed(Arr.headNonEmpty(sameLetter))
      })
    )
}
