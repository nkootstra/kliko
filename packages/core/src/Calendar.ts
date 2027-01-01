/**
 * The questions people ask, answered over every registered collector:
 * which address is this, what is collected when, what is next.
 *
 * `resolve` routes an address by its municipality. The `Locator` says which
 * municipality the postcode is in, and only the collector whose coverage
 * lists that municipality is asked. Coverage is an allowlist: a municipality
 * no collector serves is `NotCovered`, and a locator outage is an outage.
 * Kliko never falls back to asking every collector, so an address only ever
 * reaches the provider that serves it, and on a dated switch the one that
 * serves it on the days asked about.
 *
 * Coverage can be dated (`starts`, `handovers`): a collector answers for a
 * municipality only within its window. Each day is answered by the collector
 * whose window holds it: a range across a switch is stitched (the old
 * collector's days through its last day, the next one's from its first), so
 * the next collector learns the address only when a question reaches its days.
 *
 * `answer` and `answerNext` give everything one question needs (pickups, the
 * days Kliko has no data for, how far the calendar is known, what it cannot
 * date) from one lookup at the next collector. They degrade: when the next
 * collector, or a collector that starts later, is down, the days it holds come
 * back as an `Unavailable` gap and the rest is still answered. Days Kliko
 * has no data for are gaps, never shown as "no pickups".
 */
import * as Arr from "effect/Array"
import * as Context from "effect/Context"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Predicate from "effect/Predicate"
import * as Record from "effect/Record"
import { type Address, type AddressInput, type AddressQuery, toQuery } from "./Address.ts"
import {
  type Coverage,
  isWithin,
  notFoundFor,
  notListedFor,
  pendingOf,
  selectAddress,
  type WasteCollector,
  type Window,
  windowOf
} from "./Collector.ts"
import {
  type AddressNotFound,
  type AmbiguousAddress,
  type CalendarError,
  type CollectorUnavailable,
  InvalidParameters,
  NotCovered,
  type NotListed,
  type ResolveError
} from "./errors.ts"
import { Locator } from "./Locator.ts"
import type { Municipality, PendingStart, PreviousCollector, Uncarried } from "./Municipality.ts"
import {
  EMPTY_IN_JANUARY,
  type Pickup,
  NO_BIN_DAY_CONFIRMED,
  type PickupSchedule,
  type UnresolvedSchedule,
  unresolvedSchedule,
  type UpcomingPickup
} from "./PickupSchedule.ts"
import * as PickupType from "./PickupType.ts"
import * as PlainDate from "./PlainDate.ts"
import { ResponseCache } from "./ResponseCache.ts"

/** The most days any range question accepts (a year and a day, for leap years). */
export const MAX_RANGE_DAYS = 366

/**
 * How far back `knownUntil` looks for the last published day: about two
 * months, so a home whose calendar has run out (its last days of the year
 * passed, next year not published) is known until that day, never read as a
 * home without kerbside pickups. The cache's window reaches as far back.
 */
export const LOOKBACK_DAYS = 62

/** The longest range `pickups` takes: two calendar years, from today through next year's end at most. */
export const MAX_PICKUPS_RANGE_DAYS = 731

/** Two days, both inclusive, `from <= to`. */
export interface DateRange {
  readonly from: PlainDate.PlainDate
  readonly to: PlainDate.PlainDate
}

/**
 * The collector hands the municipality over on a known day: its own days stop
 * after `lastDay`. `Switches`: the next collector is in Kliko (`id`, `to` its
 * name), and its days are shown from the day after. `Ends`: Kliko does not
 * answer for `to`, who collects from the day after, as residents know them.
 */
export type UpcomingHandover = Data.TaggedEnum<{
  Switches: { readonly lastDay: PlainDate.PlainDate; readonly id: string; readonly to: string; readonly sameCollector?: true }
  Ends: { readonly lastDay: PlainDate.PlainDate; readonly to: string; readonly sameCollector?: true }
}>
export const UpcomingHandover = Data.taggedEnum<UpcomingHandover>()

/**
 * Days of a question Kliko has no data for, and why. Never "no pickups":
 * - `BeforeStart`: before the located collector's first day, with no
 *   collector in Kliko before it (`previous` collects then, when named);
 * - `AfterLastDay`: after its last day, when `next` (who collects then) is
 *   not in Kliko;
 * - `NotFoundAtNext`: after its last day, when `next` is in Kliko but does
 *   not know the address (or knows several that match);
 * - `NotListedAtNext`: after its last day, when `next` is in Kliko and lists
 *   some addresses only there (`Coverage.unlisted`), and this real address is
 *   not one of them: its registry's reason and note, never "not found";
 * - `Unavailable`: the collector that holds these days (the next one, or one
 *   that starts later) could not be reached. Ask again later.
 */
/**
 * The collector in Kliko that handed a municipality over the day before another's first day there, as a past
 * switch's `BeforeStart` gap names it, and whether only the calendar moved then (`sameCollector` on its handover).
 */
export interface HandedOverBy {
  readonly collector: string
  readonly sameCollector?: true
}

export type Gap = Data.TaggedEnum<{
  BeforeStart: {
    readonly days: DateRange
    readonly firstDay: PlainDate.PlainDate
    readonly collector: string
    /** Who collects until then, when the registry names it. */
    readonly previous?: PreviousCollector | undefined
    /**
     * The collector in Kliko that handed the municipality over the day before (a past switch), and whether only
     * the calendar moved then (`sameCollector` on its handover).
     */
    readonly handedOverBy?: HandedOverBy | undefined
  }
  AfterLastDay: { readonly days: DateRange; readonly lastDay: PlainDate.PlainDate; readonly next: string }
  NotFoundAtNext: { readonly days: DateRange; readonly lastDay: PlainDate.PlainDate; readonly next: string }
  NotListedAtNext: {
    readonly days: DateRange
    readonly lastDay: PlainDate.PlainDate
    readonly next: string
    /** Why `next`'s calendar leaves the address out (`Unlisted.reason`). */
    readonly reason: string
    /** What `next`'s calendar leaves out for every address there (`Unlisted.note`). */
    readonly note: string
  }
  Unavailable: { readonly days: DateRange; readonly collector: string; readonly error: CollectorUnavailable }
}>
export const Gap = Data.taggedEnum<Gap>()

/** Everything one question about a range needs, from one lookup at the next collector. */
export interface Answer {
  readonly range: DateRange
  /** Sorted by date then type, each day from the collector whose window holds it. */
  readonly pickups: ReadonlyArray<Pickup>
  /** The days of the range Kliko has no data for, in date order. */
  readonly gaps: ReadonlyArray<Gap>
  /** As `knownUntil`, with this range as the question. */
  readonly knownUntil: Option.Option<PlainDate.PlainDate>
  /** As `unresolved`, with this range as the question. */
  readonly unresolved: ReadonlyArray<UnresolvedSchedule>
  /**
   * When the range reaches the days after a switch and the next collector's
   * calendar lists only some addresses there: its note, for those days (the
   * located address's own `partial` covers the days before).
   */
  readonly nextPartial: Option.Option<NextPartial>
  /** As `uncarried`: the notes of collections the located collector's calendar does not carry for this home. */
  readonly uncarried: ReadonlyArray<string>
}

/** The next collector's partial listing, for the days after a switch. */
export interface NextPartial {
  readonly collector: string
  readonly from: PlainDate.PlainDate
  readonly note: string
}

/**
 * A question's days, cut by the located collector's window: `Own` inside it,
 * `Next` after its last day when the next collector is in Kliko, `Nobody`
 * where no collector in Kliko holds them.
 */
export type Piece = Data.TaggedEnum<{
  Own: { readonly days: DateRange }
  Next: { readonly days: DateRange }
  Nobody: { readonly days: DateRange }
}>
export const Piece = Data.taggedEnum<Piece>()

/** An address, the collector that serves it, and the served municipality it was found under. */
export interface Located {
  readonly collector: Pick<WasteCollector, "id" | "name" | "attribution">
  readonly address: Address
  readonly municipality: Municipality
  /** The query it was found for: a switch looks the address up at the next collector with it. */
  readonly query: AddressQuery
  /**
   * Present when the collector's calendar lists only some addresses in this
   * municipality (`Coverage.unlisted`): what it leaves out, to show with every
   * answer, so a type it does not list is never read as "not collected".
   */
  readonly partial?: { readonly listed: string; readonly note: string }
  /** Present when the collector hands this municipality over on a known day. */
  readonly handover?: UpcomingHandover
  /** Present when the collector starts there after today, with no collector in Kliko before it. */
  readonly start?: PendingStart
}

/** A registered collector as consumers see it: who, and where. */
export interface CollectorInfo {
  readonly id: string
  readonly name: string
  readonly coverage: Coverage
}

export class Calendar extends Context.Service<Calendar, {
  /** The registered collectors and where each answers. */
  readonly collectors: Arr.NonEmptyReadonlyArray<CollectorInfo>
  /** Validates the input, finds the collector that serves it and the one address it means. */
  readonly resolve: (input: AddressInput) => Effect.Effect<Located, ResolveError>
  /**
   * Every pickup between two dates (inclusive), sorted by date then type, each
   * day from the collector whose window holds it.
   */
  readonly pickups: (
    at: Located,
    range: { readonly from: PlainDate.PlainDate; readonly to: PlainDate.PlainDate }
  ) => Effect.Effect<ReadonlyArray<Pickup>, CalendarError>
  /** Pickups from today (Europe/Amsterdam) through `days` days ahead, optionally of some types only. */
  readonly upcoming: (
    at: Located,
    options: { readonly days: number; readonly types?: ReadonlyArray<PickupType.PickupType> | undefined }
  ) => Effect.Effect<ReadonlyArray<UpcomingPickup>, CalendarError>
  /** What is collected on one day. */
  readonly on: (at: Located, date: PlainDate.PlainDate) => Effect.Effect<ReadonlyArray<PickupType.PickupType>, CalendarError>
  /** The next pickup from today (inclusive) of `type`, or of any kerbside type (not a mobile drop-off), within a year. */
  readonly next: (
    at: Located,
    type?: PickupType.PickupType | undefined
  ) => Effect.Effect<Option.Option<UpcomingPickup>, CalendarError>
  /**
   * The last day the collector has published pickups for, from
   * {@link LOOKBACK_DAYS} back to a year ahead; `None` when it has published
   * nothing for this address in that time. Collectors publish next year's
   * calendar late in the year, so "no pickup after this date" means "not
   * published yet", not "no collection". It can be before today: the
   * calendar has run out, and nothing after that day is published yet.
   *
   * Across a switch, the next collector's days count only when `asked` (the
   * question's range) reaches them: otherwise it is not asked, and a collector
   * that publishes past its last day is known through that day.
   */
  readonly knownUntil: (
    at: Located,
    asked?: DateRange | undefined
  ) => Effect.Effect<Option.Option<PlainDate.PlainDate>, CalendarError>
  /**
   * Collections the collector lists for this address whose dates Kliko cannot
   * work out (a 4-weekly route without a start week, say), one per type and
   * reason. They are never pickups: the calendar is incomplete for these types,
   * whatever `knownUntil` says. The next collector's count too only when
   * `asked` reaches its days, as for `knownUntil`.
   */
  readonly unresolved: (
    at: Located,
    asked?: DateRange | undefined
  ) => Effect.Effect<ReadonlyArray<UnresolvedSchedule>, CalendarError>
  /**
   * One question about a range, answered as far as it can be: a collector
   * that holds some of its days but is down (the next one, or one that starts
   * later) leaves an `Unavailable` gap instead of failing the question. An
   * outage of the located collector that serves today fails a question that
   * holds any of its days. A question wholly on the next collector's days is
   * still answered: the outage is logged and the located collector's
   * unresolved schedules are left out.
   */
  readonly answer: (at: Located, range: DateRange) => Effect.Effect<Answer, CalendarError>
  /**
   * The next pickup from today (as `next`), and the answer over the days up to
   * it (a year when there is none): the next collector is asked only when
   * nothing comes before its days.
   */
  readonly answerNext: (
    at: Located,
    type?: PickupType.PickupType | undefined
  ) => Effect.Effect<{ readonly next: Option.Option<UpcomingPickup>; readonly answer: Answer }, CalendarError>
  /**
   * The notes of collections the located collector's calendar does not carry in this municipality
   * (`Coverage.uncarried`), each unless the home's calendar holds a day of one of its types, from
   * {@link LOOKBACK_DAYS} back to a year ahead. Read from the registry when asked, never stored, so a cached or
   * stale calendar carries them too. A collector that cannot answer leaves every note in: Kliko then knows no day.
   */
  readonly uncarried: (at: Located) => Effect.Effect<ReadonlyArray<string>>
}>()("@kliko/core/Calendar") {}

/**
 * Cuts a range by a window: the days before its first day (`Nobody`), inside
 * it (`Own`) and after its last day (`Next` when `switches`, else `Nobody`).
 * The pieces are in order, never overlap, and together are exactly the range.
 */
export const piecesOf = (range: DateRange, window: Window, switches: boolean): ReadonlyArray<Piece> => {
  const before = Option.flatMap(window.firstDay, (first) =>
    range.from < first ? Option.some(Piece.Nobody({ days: { from: range.from, to: earlier(range.to, PlainDate.addDays(first, -1)) } })) : Option.none())
  const own = Option.map(clamp(window, range), (days) => Piece.Own({ days }))
  const after = Option.flatMap(window.lastDay, (last) => {
    if (range.to <= last) return Option.none()
    const days = { from: later(range.from, PlainDate.addDays(last, 1)), to: range.to }
    return Option.some(switches ? Piece.Next({ days }) : Piece.Nobody({ days }))
  })
  return Arr.getSomes([before, own, after])
}

const byDateThenType: Order.Order<Pickup> = Order.combine(
  Order.mapInput(PlainDate.Order, (pickup: Pickup) => pickup.date),
  Order.mapInput(PickupType.Order, (pickup: Pickup) => pickup.type)
)

/**
 * Flattens grouped schedules into single pickups, sorted by date then type.
 * A schedule Kliko cannot date (`unresolved`) yields none, whatever dates it carries.
 */
export const flatten = (schedules: ReadonlyArray<PickupSchedule>): ReadonlyArray<Pickup> =>
  Arr.sort(
    Arr.flatMap(schedules, (schedule) =>
      Arr.map(schedule.unresolved === undefined ? schedule.dates : [], (date): Pickup => ({
        date,
        type: schedule.type,
        ...(schedule.putOut === undefined ? {} : { putOut: schedule.putOut })
      }))),
    byDateThenType
  )

const checkDays = (days: number): Effect.Effect<number, InvalidParameters> =>
  Number.isInteger(days) && days >= 0 && days <= MAX_RANGE_DAYS
    ? Effect.succeed(days)
    : Effect.fail(new InvalidParameters({ message: `days must be a whole number from 0 to ${MAX_RANGE_DAYS}, got ${days}` }))

/** The collector's partial listing in a municipality (`Coverage.unlisted`), if it has one there. */
const unlistedIn = (coverage: Coverage, municipality: Municipality) =>
  Arr.findFirst(coverage.unlisted ?? [], (u) => u.municipality.code === municipality.code)

/**
 * Asks the collectors that serve the address's municipality (normally one)
 * in turn until one knows the address. A miss or an outage moves on to the
 * next; an answer, an ambiguous address or bad input stops the search. If
 * every collector missed, an outage among them outranks "not listed", which
 * outranks "not found": the collector that was down may serve the address,
 * and a real address is never answered as not found. An out-of-area answer
 * (`outOfArea`) never replaces a real outage, before or after it.
 *
 * `NotListed` stands only where the registry says the collector lists some
 * addresses (`Coverage.unlisted`), with the registry's reason and the
 * municipality the address was routed under; anywhere else it is "not found".
 */
const findAcross = (
  collectors: Arr.NonEmptyReadonlyArray<readonly [WasteCollector, Municipality]>,
  query: AddressQuery
): Effect.Effect<Located, AddressNotFound | NotListed | AmbiguousAddress | CollectorUnavailable> => {
  type Found = Effect.Effect<Located, AddressNotFound | NotListed | AmbiguousAddress | CollectorUnavailable>
  const attempt = ([collector, municipality]: readonly [WasteCollector, Municipality]): Found => {
    const partial = unlistedIn(collector.coverage, municipality)
    return collector.findAddresses(query).pipe(
      Effect.catchTag("NotListed", (): Effect.Effect<never, AddressNotFound | NotListed> =>
        Option.match(partial, {
          onNone: () => Effect.fail(notFoundFor(query)),
          onSome: (unlisted) => Effect.fail(notListedFor(query, collector.name, unlisted))
        })),
      Effect.flatMap((candidates) => selectAddress(query, candidates)),
      Effect.map((address): Located => ({
        collector: {
          id: collector.id,
          name: collector.name,
          ...(collector.attribution === undefined ? {} : { attribution: collector.attribution })
        },
        address,
        municipality,
        query,
        ...Option.match(partial, {
          onNone: () => ({}),
          onSome: (unlisted) => ({ partial: { listed: unlisted.listed, note: unlisted.note } })
        })
      }))
    )
  }
  const [first, ...rest] = collectors
  return Arr.reduce(rest, attempt(first), (previous, collector) =>
    previous.pipe(
      Effect.catchTags({
        AddressNotFound: (missed) => attempt(collector).pipe(Effect.catchTag("AddressNotFound", () => Effect.fail(missed))),
        NotListed: (unlisted) => attempt(collector).pipe(Effect.catchTag("AddressNotFound", () => Effect.fail(unlisted))),
        // An outage is kept when the next collector says the address is not its own (not found, not listed, or
        // out of its area), so a real outage never ends as "not found"; a real outage of the next wins over an
        // out-of-area answer before it.
        CollectorUnavailable: (down) =>
          attempt(collector).pipe(
            Effect.catchTags({ AddressNotFound: () => Effect.fail(down), NotListed: () => Effect.fail(down) }),
            Effect.catchIf(
              (error): error is CollectorUnavailable => Predicate.isTagged(error, "CollectorUnavailable") && error.reason === "outOfArea",
              () => Effect.fail(down)
            )
          )
      })
    ))
}

/** A collector's answer that the address is not one of its own: not found, or placed in a municipality it does not serve. */
const isMiss = (error: AddressNotFound | NotListed | AmbiguousAddress | CollectorUnavailable): error is AddressNotFound | CollectorUnavailable =>
  Predicate.isTagged(error, "AddressNotFound") || (Predicate.isTagged(error, "CollectorUnavailable") && error.reason === "outOfArea")

/**
 * Asks the collectors that serve today, as {@link findAcross}. A postcode can lie in a municipality one of them took
 * over and in another that the collector which handed it over still serves (it is routed by that one). The address
 * may then be in either, and the collector that handed it over may still list it: those that took over are asked
 * first, one at a time. Found there, it answers. Missed there (not found, or out of its area), the next is asked, and
 * at last the earlier collector: the address is in the municipality that collector still serves. Any other answer
 * (down, switched off, ambiguous, listed only in part) stops the search: the address may be in the municipality the
 * earlier collector no longer serves, so its calendar is never passed off as this address's. Residents of the kept
 * municipality on such a postcode then get no dates either, and the message names the collector that took over.
 * When every collector asked says the address is not its own (not found or out of its area), it is not found.
 */
const findServing = (
  serving: Arr.NonEmptyReadonlyArray<readonly [WasteCollector, Municipality]>,
  query: AddressQuery,
  today: PlainDate.PlainDate
): Effect.Effect<Located, AddressNotFound | NotListed | AmbiguousAddress | CollectorUnavailable> => {
  const tookOver = ([collector, m]: readonly [WasteCollector, Municipality]) =>
    Arr.some(serving, ([other]) => other.id !== collector.id && Option.isSome(handedOver(other.coverage, m, today)))
  const takers = Arr.filter(serving, tookOver)
  const rest = Arr.filter(serving, (route) => !tookOver(route))
  if (!Arr.isReadonlyArrayNonEmpty(takers) || !Arr.isReadonlyArrayNonEmpty(rest)) return findAcross(serving, query)
  // `outOfArea` is a definite "not mine", never an outage: when no collector asked has the address, it is not found,
  // as on a postcode that is not shared, never an outage sending the resident to a collector that said it is not theirs.
  const ask = (left: ReadonlyArray<readonly [WasteCollector, Municipality]>): Effect.Effect<Located, AddressNotFound | NotListed | AmbiguousAddress | CollectorUnavailable> =>
    Arr.isReadonlyArrayNonEmpty(left)
      ? findAcross([Arr.headNonEmpty(left)], query).pipe(Effect.catchIf(isMiss, () => ask(Arr.tailNonEmpty(left))))
      : findAcross(rest, query).pipe(
        Effect.catchIf(isMiss, (missed) => Effect.fail(Predicate.isTagged(missed, "AddressNotFound") ? missed : notFoundFor(query)))
      )
  return ask(takers)
}

/**
 * The municipality a collector answers for at an address, of those its
 * postcode lies in: the served one whose window holds today, else one it
 * starts serving later, else the first it serves (to say who took it over). A
 * postcode across two municipalities of one collector is routed by the one it
 * serves today: the collector cannot say which the address is in.
 */
const placeOf = (
  coverage: Coverage,
  municipalities: ReadonlyArray<Municipality>,
  today: PlainDate.PlainDate
): Option.Option<Municipality> => {
  const mine = Arr.filter(coverage.served, (served) => Arr.some(municipalities, (m) => m.code === served.code))
  return Arr.findFirst(mine, (m) => isWithin(windowOf(coverage, m), today)).pipe(
    Option.orElse(() => Arr.findFirst(mine, (m) => Option.isSome(notStarted(coverage, m, today)))),
    Option.orElse(() => Arr.head(mine))
  )
}

/** The handover of a municipality whose last day is before today: the collector no longer serves it. */
const handedOver = (coverage: Coverage, municipality: Municipality, today: PlainDate.PlainDate) =>
  Arr.findFirst(coverage.handovers ?? [], (h) => h.municipality.code === municipality.code && h.lastDay < today)

/** The start of a municipality the collector takes over after today: it does not serve it yet. */
const notStarted = (coverage: Coverage, municipality: Municipality, today: PlainDate.PlainDate) =>
  Option.map(
    Arr.findFirst(coverage.starts ?? [], (s) => s.municipality.code === municipality.code && today < s.firstDay),
    pendingOf
  )

/** The later of two days. */
const later = (a: PlainDate.PlainDate, b: PlainDate.PlainDate) => (a < b ? b : a)

/** The earlier of two days. */
const earlier = (a: PlainDate.PlainDate, b: PlainDate.PlainDate) => (a < b ? a : b)

/** A range narrowed to the window; `None` when they don't meet. */
const clamp = (
  window: Window,
  range: { readonly from: PlainDate.PlainDate; readonly to: PlainDate.PlainDate }
): Option.Option<{ readonly from: PlainDate.PlainDate; readonly to: PlainDate.PlainDate }> => {
  const from = Option.match(window.firstDay, { onNone: () => range.from, onSome: (first) => later(first, range.from) })
  const to = Option.match(window.lastDay, { onNone: () => range.to, onSome: (last) => earlier(last, range.to) })
  return from <= to ? Option.some({ from, to }) : Option.none()
}

/**
 * Why no collector answers for these municipalities: the reason a collector
 * gave for leaving one out, else plain "not covered".
 */
const notCovered = (
  collectors: ReadonlyArray<WasteCollector>,
  postCode: string,
  municipalities: Arr.NonEmptyReadonlyArray<Municipality>
): NotCovered =>
  Arr.findFirst(collectors, (collector) =>
    Option.map(
      Arr.findFirst(collector.coverage.excluded, (excluded) =>
        Arr.some(municipalities, (m) => m.code === excluded.municipality.code)),
      (excluded) =>
        new NotCovered({
          postCode,
          municipality: excluded.municipality.name,
          collector: collector.name,
          reason: excluded.reason,
          ...(excluded.starts === undefined ? {} : { starts: excluded.starts })
        })
    )).pipe(
      Option.getOrElse(() => new NotCovered({ postCode, municipality: Arr.headNonEmpty(municipalities).name }))
    )

const duplicates = (values: ReadonlyArray<string>) =>
  Record.keys(Record.filter(Arr.groupBy(values, (value) => value), (group) => group.length > 1))

/** One collector serving one municipality, over its window there. */
interface Placement {
  readonly collector: WasteCollector
  readonly code: string
  readonly window: Window
}

/**
 * A municipality two collectors serve is a switch only when one hands it over
 * the day before the other starts there. Anything else (a gap, an overlap, a
 * start with no handover, a third collector) is a registry mistake.
 */
const switchProblems = (code: string, placements: ReadonlyArray<Placement>): ReadonlyArray<string> => {
  if (placements.length < 2) return []
  const [a, b] = placements
  if (placements.length > 2 || a === undefined || b === undefined) {
    return [`municipality ${code} is served by ${placements.length} collectors`]
  }
  const pairing = (before: Placement, after: Placement) =>
    Option.flatMap(before.window.lastDay, (last) => Option.map(after.window.firstDay, (first) => ({ before, after, last, first })))
  // Either may be registered first, and either may carry dates of its own on the other side.
  const pairings = Arr.getSomes([pairing(a, b), pairing(b, a)])
  if (Arr.some(pairings, ({ first, last }) => PlainDate.addDays(last, 1) === first)) return []
  return Option.match(Arr.head(pairings), {
    onNone: () => [
      `municipality ${code} is served by two collectors ("${a.collector.id}", "${b.collector.id}") ` +
      "without a switch: one must hand it over the day before the other starts"
    ],
    onSome: ({ after, before, first, last }) => [
      `municipality ${code} switches from "${before.collector.id}" (last day ${last}) to "${after.collector.id}" ` +
      `(first day ${first}) with ${first <= last ? "an overlap" : "a gap"}`
    ]
  })
}

/** A registry mistake (a municipality served twice, a duplicate id) is a bug: the layer refuses to build. */
const checkRegistry = (collectors: Arr.NonEmptyReadonlyArray<WasteCollector>): Effect.Effect<void> => {
  const ids = Arr.map(collectors, (c) => c.id)
  const placements = Arr.flatMap(collectors, (collector) =>
    Arr.map(collector.coverage.served, (m): Placement => ({ collector, code: m.code, window: windowOf(collector.coverage, m) })))
  const shared = Arr.flatMap(
    Record.toEntries(Arr.groupBy(placements, (p) => p.code)),
    ([code, group]) => switchProblems(code, group)
  )
  const dated = (
    label: string,
    entries: (coverage: Coverage) => ReadonlyArray<{ readonly municipality: Municipality }>
  ) =>
    Arr.flatMap(collectors, (c) => [
      ...Arr.map(
        Arr.filter(entries(c.coverage), (e) => !Arr.some(c.coverage.served, (m) => m.code === e.municipality.code)),
        (e) => `"${c.id}" ${label} ${e.municipality.code}, which it does not serve`
      ),
      ...Arr.map(
        duplicates(Arr.map(entries(c.coverage), (e) => e.municipality.code)),
        (code) => `"${c.id}" ${label} ${code} twice`
      )
    ])
  // A collector in Kliko that hands the municipality over answers until then: naming another before it is a
  // contradiction. The collector's own handover (it starts, then leaves) is not.
  const doublePrevious = Arr.flatMap(collectors, (c) =>
    Arr.map(
      Arr.filter(c.coverage.starts ?? [], (s) =>
        s.previous !== undefined &&
        Arr.some(collectors, (other) =>
          other.id !== c.id && Arr.some(other.coverage.handovers ?? [], (h) => h.municipality.code === s.municipality.code))),
      (s) => `"${c.id}" names ${s.previous?.collector ?? ""} before it in ${s.municipality.code}, which a collector in Kliko hands over`
    ))
  const emptyWindows = Arr.flatMap(placements, (p) =>
    Option.match(Option.flatMap(p.window.firstDay, (first) => Option.map(p.window.lastDay, (last) => ({ first, last }))), {
      onNone: () => [],
      onSome: ({ first, last }) =>
        first <= last ? [] : [`"${p.collector.id}" starts ${p.code} on ${first}, after its last day ${last}`]
    }))
  // An uncarried note is the located collector's alone: it never crosses a switch to the next collector (or back to
  // the one before), so a municipality with a dated start or handover, at any collector, cannot have one.
  const switching = Arr.flatMap(collectors, (c) => [
    ...Arr.map(c.coverage.starts ?? [], (s) => s.municipality.code),
    ...Arr.map(c.coverage.handovers ?? [], (h) => h.municipality.code)
  ])
  const uncarriedAcrossSwitch = Arr.flatMap(collectors, (c) =>
    Arr.map(
      Arr.filter(c.coverage.uncarried ?? [], (u) => Arr.contains(switching, u.municipality.code)),
      (u) => `"${c.id}" does not carry some collections in ${u.municipality.code}, which has a dated switch: the note would not cross it`
    ))
  // As an uncarried note, the schedule is the located collector's alone and would not cross a switch.
  const treeDayOnlyAcrossSwitch = Arr.flatMap(collectors, (c) =>
    Arr.map(
      Arr.filter(c.coverage.treeDayOnly ?? [], (t) => Arr.contains(switching, t.municipality.code)),
      (t) => `"${c.id}" may list only a Christmas-tree day in ${t.municipality.code}, which has a dated switch: the warning would not cross it`
    ))
  const problems = [
    ...Arr.map(duplicates(ids), (id) => `collector id "${id}" is registered twice`),
    ...shared,
    ...dated("hands over", (coverage) => coverage.handovers ?? []),
    ...dated("starts", (coverage) => coverage.starts ?? []),
    ...dated("lists some addresses only in", (coverage) => coverage.unlisted ?? []),
    ...dated("does not carry some collections in", (coverage) => coverage.uncarried ?? []),
    ...dated("may list only a Christmas-tree day in", (coverage) => coverage.treeDayOnly ?? []),
    ...uncarriedAcrossSwitch,
    ...treeDayOnlyAcrossSwitch,
    ...emptyWindows,
    ...doublePrevious
  ]
  return Arr.isReadonlyArrayNonEmpty(problems)
    ? Effect.die(new InvalidParameters({ message: `Calendar registry: ${Arr.join(problems, "; ")}` }))
    : Effect.void
}

/** The next collector's lookup for one question, as a value: an outage is a gap, not a failure. */
type Lookup = Data.TaggedEnum<{
  Found: { readonly at: Located }
  Missing: {}
  Unlisted: { readonly reason: string; readonly note: string }
  Down: { readonly error: CollectorUnavailable }
}>
const Lookup = Data.taggedEnum<Lookup>()

/** One question: the address, and the next collector's lookup (memoized: asked at most once). */
interface Asked {
  readonly at: Located
  readonly next: Effect.Effect<Option.Option<Lookup>, InvalidParameters>
}

/** One piece of a question, answered: its pickups, or why Kliko has no data for its days. */
interface Part {
  readonly pickups: ReadonlyArray<Pickup>
  readonly gap: Option.Option<Gap>
}

/** A scan for the next pickup: the pieces asked so far, and the pickup once found. */
interface Scan {
  readonly parts: ReadonlyArray<Part>
  readonly found: Option.Option<Pickup>
}

/** A collector that holds some days of a question is down: logged, and the days become a gap. */
const warnDown = (error: CollectorUnavailable) =>
  Effect.logWarning("collector unavailable", { collector: error.collector, transient: error.transient, reason: error.reason, detail: error.detail })

export const make = Effect.fn("Calendar.make")(function*(collectors: Arr.NonEmptyReadonlyArray<WasteCollector>) {
  yield* checkRegistry(collectors)
  const cache = yield* ResponseCache
  const locator = cache.wrapLocator(yield* Locator)
  const cached = Arr.map(collectors, cache.wrap)
  const byId = (id: string): Effect.Effect<WasteCollector, InvalidParameters> =>
    Effect.fromOption(
      Arr.findFirst(cached, (collector) => collector.id === id),
      () => new InvalidParameters({ message: `No collector "${id}" in this calendar` })
    )

  /** The handover ahead of a collector in a municipality, and whether Kliko answers for the next collector then. */
  const handoverOf = (collectorId: string, municipality: Municipality): Option.Option<UpcomingHandover> =>
    Option.flatMap(Arr.findFirst(collectors, (c) => c.id === collectorId), (collector) =>
      Option.map(
        Arr.findFirst(collector.coverage.handovers ?? [], (h) => h.municipality.code === municipality.code),
        (h): UpcomingHandover => {
          const next = Arr.findFirst(collectors, (c) =>
            c.id !== collector.id && Arr.some(c.coverage.served, (m) => m.code === municipality.code) &&
            Option.contains(windowOf(c.coverage, municipality).firstDay, PlainDate.addDays(h.lastDay, 1)))
          // Only the calendar moves: said so, so answers never announce a new collector.
          const same: { readonly sameCollector?: true } = h.sameCollector === true ? { sameCollector: true } : {}
          return Option.match(next, {
            onNone: () => UpcomingHandover.Ends({ lastDay: h.lastDay, to: h.to, ...same }),
            onSome: (c) => UpcomingHandover.Switches({ lastDay: h.lastDay, id: c.id, to: c.name, ...same })
          })
        }
      ))

  const resolve = Effect.fn("Calendar.resolve")(function*(input: AddressInput) {
    const query = yield* toQuery(input)
    const municipalities = yield* locator.municipalities(query.postCode)
    if (!Arr.isReadonlyArrayNonEmpty(municipalities)) return yield* notFoundFor(query)
    const today = yield* PlainDate.today()
    // One route per collector: the municipality it answers for here (see placeOf).
    const routes = Arr.getSomes(Arr.map(cached, (collector) =>
      Option.map(placeOf(collector.coverage, municipalities, today), (m) => [collector, m] as const)))
    // The collector whose window holds today answers.
    const serving = Arr.filter(routes, ([collector, m]) => isWithin(windowOf(collector.coverage, m), today))
    if (Arr.isReadonlyArrayNonEmpty(serving)) {
      const at = yield* findServing(serving, query, today)
      return Option.match(handoverOf(at.collector.id, at.municipality), {
        onNone: () => at,
        onSome: (handover): Located => ({ ...at, handover })
      })
    }
    // None yet, but one starts later with none before it in Kliko: it answers, with its days from its first day
    // only, and every earlier day reported as a gap (never as "no pickups").
    const pending = Arr.getSomes(Arr.map(routes, ([collector, m]) =>
      Option.map(notStarted(collector.coverage, m, today), (first) => [collector, m, first] as const)))
    if (Arr.isReadonlyArrayNonEmpty(pending)) {
      const [, firstMunicipality, firstStart] = pending[0]
      // Down before its first day: answer as not covered yet, keeping the day and who collects until then, so the
      // resident is still pointed to a calendar (never an outage for days that are not its own yet). Only a short
      // outage is worth asking again for; a lasting one (an answer it cannot read) is said as such.
      const at = yield* findAcross(Arr.map(pending, ([c, m]): readonly [WasteCollector, Municipality] => [c, m]), query).pipe(
        Effect.catchTag("CollectorUnavailable", (error) =>
          Effect.andThen(
            warnDown(error),
            Effect.fail(
              new NotCovered({
                postCode: query.postCode,
                municipality: firstMunicipality.name,
                collector: error.collector,
                starts: firstStart,
                reason: error.transient
                  ? `${error.collector}'s calendar cannot be reached right now`
                  : `Kliko cannot read ${error.collector}'s calendar for this address`,
                transient: error.transient
              })
            )
          ))
      )
      const start = Option.getOrElse(
        Arr.findFirst(pending, ([c]) => c.id === at.collector.id).pipe(Option.map(([, , first]) => first)),
        (): PendingStart => ({ firstDay: today })
      )
      return Option.match(handoverOf(at.collector.id, at.municipality), {
        onNone: (): Located => ({ ...at, start }),
        onSome: (handover): Located => ({ ...at, handover, start })
      })
    }
    // Past its last day, with no collector in Kliko after it: say who collects now, never "no pickups".
    const gone = Arr.findFirst(routes, ([collector, m]) =>
      Option.map(handedOver(collector.coverage, m, today), (h) =>
        new NotCovered({
          postCode: query.postCode,
          municipality: m.name,
          collector: h.to,
          reason: `${collector.name} collected in ${m.name} until ${h.lastDay}; ${h.to} collects there now. ` +
            `Kliko answers for ${m.name} again once ${h.to}'s calendar there is verified.`
        })))
    return yield* Option.getOrElse(gone, () => notCovered(collectors, query.postCode, municipalities))
  })

  /**
   * The address at the next collector of a switch, looked up with the same query, as a value: `Found`, `Missing`
   * (not found or ambiguous there) or `Down`. `None` when the handover is not a switch inside Kliko.
   */
  const lookupNext = (at: Located): Effect.Effect<Option.Option<Lookup>, InvalidParameters> => {
    const handover = at.handover
    if (handover === undefined) return Effect.succeed(Option.none())
    return UpcomingHandover.$match(handover, {
      Ends: () => Effect.succeed(Option.none<Lookup>()),
      Switches: ({ id }) =>
        Effect.flatMap(byId(id), (collector) =>
          findAcross([[collector, at.municipality]], at.query).pipe(
            Effect.map((found) => Lookup.Found({ at: found })),
            Effect.catchTags({
              AddressNotFound: () => Effect.succeed(Lookup.Missing()),
              // A real address its calendar does not list: no days from it, and its own reasons, never "not found".
              NotListed: (unlisted) =>
                Effect.succeed(Option.match(unlistedIn(collector.coverage, at.municipality), {
                  onNone: () => Lookup.Missing(),
                  onSome: ({ note }) => Lookup.Unlisted({ reason: unlisted.reason, note })
                })),
              AmbiguousAddress: () => Effect.succeed(Lookup.Missing()),
              CollectorUnavailable: (error) => Effect.as(warnDown(error), Lookup.Down({ error }))
            }),
            Effect.map(Option.some)
          ))
    })
  }

  /** One question: the address, and the next collector's lookup, made at most once and only when needed. */
  const ask = (at: Located): Effect.Effect<Asked> =>
    Effect.map(Effect.cached(lookupNext(at)), (next) => ({ at, next }))

  /** One collector's own pickups for an address within a range, the range already inside its window. */
  const ownPickups = (at: Located, days: DateRange) =>
    Effect.flatMap(byId(at.collector.id), (collector) =>
      Effect.map(
        collector.schedules({ addressId: at.address.id, from: days.from, to: days.to, municipality: at.municipality }),
        (schedules) => Arr.sort(Arr.filter(flatten(schedules), (pickup) => days.from <= pickup.date && pickup.date <= days.to), byDateThenType)
      ))

  const piecesFor = (at: Located, range: DateRange) =>
    Effect.map(byId(at.collector.id), (collector) =>
      piecesOf(
        range,
        windowOf(collector.coverage, at.municipality),
        at.handover !== undefined && UpcomingHandover.$is("Switches")(at.handover)
      ))

  const checkRange = (range: DateRange): Effect.Effect<DateRange, InvalidParameters> =>
    range.from > range.to
      ? Effect.fail(new InvalidParameters({ message: `The range starts (${range.from}) after it ends (${range.to})` }))
      : PlainDate.daysBetween(range.from, range.to) > MAX_PICKUPS_RANGE_DAYS
      ? Effect.fail(new InvalidParameters({ message: `The range may span at most ${MAX_PICKUPS_RANGE_DAYS} days` }))
      : Effect.succeed(range)

  /** The collector in Kliko that hands a municipality over the day before a first day, as `BeforeStart` names it. */
  const handedOverBy = (municipality: Municipality, firstDay: PlainDate.PlainDate) =>
    Arr.findFirst(collectors, (c) =>
      Option.map(
        Arr.findFirst(c.coverage.handovers ?? [], (h) =>
          h.municipality.code === municipality.code && h.lastDay === PlainDate.addDays(firstDay, -1)),
        (h): HandedOverBy =>
          h.sameCollector === true ? { collector: c.name, sameCollector: true } : { collector: c.name }
      ))

  /** The collector's start in the located municipality: pending, or already passed (a past question before it). */
  const startOf = (at: Located) =>
    Effect.map(byId(at.collector.id), (collector) =>
      Option.orElse(
        Option.fromNullishOr(at.start),
        () =>
          Option.map(
            Arr.findFirst(collector.coverage.starts ?? [], (s) => s.municipality.code === at.municipality.code),
            pendingOf
          )
      ))

  const answered = (pickups: ReadonlyArray<Pickup>): Part => ({ pickups, gap: Option.none() })
  const missing = (gap: Gap): Part => ({ pickups: [], gap: Option.some(gap) })

  /**
   * The located collector's own days. A collector that starts here later is down: those days are `Unavailable`.
   * One that serves today is down: the question fails, as any outage.
   */
  const ownPart = (at: Located, days: DateRange): Effect.Effect<Part, CalendarError> =>
    at.start === undefined
      ? Effect.map(ownPickups(at, days), answered)
      : ownPickups(at, days).pipe(
        Effect.map(answered),
        Effect.catchTag("CollectorUnavailable", (error) =>
          Effect.as(warnDown(error), missing(Gap.Unavailable({ days, collector: at.collector.name, error }))))
      )

  /** One piece of a question: the next collector is asked only for a `Next` piece. */
  const partOf = (q: Asked, piece: Piece): Effect.Effect<Part, CalendarError> =>
    Piece.$match(piece, {
      Own: ({ days }) => ownPart(q.at, days),
      Next: ({ days }) =>
        Effect.flatMap(q.next, (lookup) =>
          Option.match(Option.flatMap(Option.fromNullishOr(q.at.handover), (h) => Option.map(lookup, (l) => [h, l] as const)), {
            onNone: () => Effect.succeed(answered([])),
            onSome: ([handover, found]) =>
              Lookup.$match(found, {
                Found: ({ at: next }) =>
                  ownPickups(next, days).pipe(
                    Effect.map(answered),
                    Effect.catchTag("CollectorUnavailable", (error) =>
                      Effect.as(warnDown(error), missing(Gap.Unavailable({ days, collector: next.collector.name, error }))))
                  ),
                Missing: () => Effect.succeed(missing(Gap.NotFoundAtNext({ days, lastDay: handover.lastDay, next: handover.to }))),
                Unlisted: ({ note, reason }) =>
                  Effect.succeed(missing(Gap.NotListedAtNext({ days, lastDay: handover.lastDay, next: handover.to, reason, note }))),
                Down: ({ error }) => Effect.succeed(missing(Gap.Unavailable({ days, collector: handover.to, error })))
              })
          })),
      Nobody: ({ days }) =>
        Effect.map(startOf(q.at), (start) => {
          if (Option.isSome(start) && days.from < start.value.firstDay) {
            const by = handedOverBy(q.at.municipality, start.value.firstDay)
            return missing(Gap.BeforeStart({
              days,
              firstDay: start.value.firstDay,
              collector: q.at.collector.name,
              ...(start.value.previous === undefined ? {} : { previous: start.value.previous }),
              ...Option.match(by, { onNone: () => ({}), onSome: (handedOverBy) => ({ handedOverBy }) })
            }))
          }
          const handover = q.at.handover
          return handover === undefined
            ? answered([])
            : missing(Gap.AfterLastDay({ days, lastDay: handover.lastDay, next: handover.to }))
        })
    })

  const partsFor = (q: Asked, range: DateRange) =>
    Effect.flatMap(piecesFor(q.at, range), (pieces) => Effect.forEach(pieces, (piece) => partOf(q, piece)))

  const gapsOf = (parts: ReadonlyArray<Part>) => Arr.getSomes(Arr.map(parts, (part) => part.gap))

  /** Strict: the first outage among the gaps fails, so a missing day is never read as "no pickups". */
  const strict = (parts: ReadonlyArray<Part>): Effect.Effect<ReadonlyArray<Pickup>, CollectorUnavailable> =>
    Option.match(Arr.findFirst(gapsOf(parts), Gap.$is("Unavailable")), {
      onNone: () => Effect.succeed(Arr.flatMap(parts, (part) => part.pickups)),
      onSome: (gap) => Effect.fail(gap.error)
    })

  const year = Effect.map(PlainDate.today(), (today): DateRange => ({ from: today, to: PlainDate.addDays(today, MAX_RANGE_DAYS) }))

  /** From {@link LOOKBACK_DAYS} ago through a year ahead: where `knownUntil` looks for the last published day. */
  const known = Effect.map(year, (days): DateRange => ({ from: PlainDate.addDays(days.from, -LOOKBACK_DAYS), to: days.to }))

  /** The located collector's schedules over `known`; `None` when one that starts later is down. */
  const ownYear = (at: Located): Effect.Effect<Option.Option<ReadonlyArray<PickupSchedule>>, CalendarError> =>
    Effect.flatMap(known, (days) =>
      Effect.flatMap(byId(at.collector.id), (collector) => {
        const published = Effect.map(collector.schedules({ addressId: at.address.id, ...days, municipality: at.municipality }), Option.some)
        return at.start === undefined
          ? published
          : published.pipe(
            Effect.catchTag("CollectorUnavailable", (error) => Effect.as(warnDown(error), Option.none()))
          )
      }))

  /**
   * The located collector's schedules for a question. One wholly on the next collector's days holds none of the located
   * collector's own: an outage there is logged and leaves its schedules out (`None`), never failing the question.
   */
  const ownYearFor = (q: Asked, asked: DateRange | undefined) =>
    Effect.flatMap(
      asked === undefined ? Effect.succeed(false) : Effect.map(piecesFor(q.at, asked), Arr.every(Piece.$is("Next"))),
      (nextOnly) =>
        nextOnly
          ? ownYear(q.at).pipe(Effect.catchTag("CollectorUnavailable", (error) => Effect.as(warnDown(error), Option.none())))
          : ownYear(q.at)
    )

  /** The next collector's address, when the question reaches its days and it was found there. */
  const nextReached = (q: Asked, asked: DateRange | undefined): Effect.Effect<Option.Option<Located>, InvalidParameters> =>
    asked === undefined
      ? Effect.succeed(Option.none())
      : Effect.flatMap(piecesFor(q.at, asked), (pieces) =>
        Arr.some(pieces, Piece.$is("Next"))
          ? Effect.map(q.next, Option.flatMap((lookup) => Lookup.$is("Found")(lookup) ? Option.some(lookup.at) : Option.none()))
          : Effect.succeed(Option.none()))

  const knownUntilOf = Effect.fn("Calendar.knownUntilOf")(function*(q: Asked, asked: DateRange | undefined) {
    const collector = yield* byId(q.at.collector.id)
    const window = windowOf(collector.coverage, q.at.municipality)
    // The same window as unresolved, so the cache answers both from one entry.
    const schedules = yield* ownYearFor(q, asked)
    // A collector that starts later is down: known through the day before its first, never "nothing published".
    const start = q.at.start
    if (Option.isNone(schedules) && start !== undefined) return Option.some(PlainDate.addDays(start.firstDay, -1))
    // One that hands over is down, asked about the next collector's days only: those days say how far it is known.
    // With none there, it is known through its last day, never "nothing published".
    const own = Option.match(schedules, {
      onNone: () => window.lastDay,
      onSome: (value) => {
        const published = flatten(value)
        const shown = Arr.filter(published, (pickup) => isWithin(window, pickup.date))
        // A collector that publishes past its last day is known through that day, the last it collects.
        const handsOver = Option.filter(window.lastDay, (last) => Arr.some(published, (pickup) => last < pickup.date))
        return Option.orElse(handsOver, () => Option.map(Arr.last(shown), (pickup) => pickup.date))
      }
    })
    // Across a switch, the next collector's days are shown, so they are known as far as it publishes them.
    const next = yield* nextReached(q, asked)
    const after = Arr.findFirst(yield* piecesFor(q.at, yield* year), Piece.$is("Next"))
    if (Option.isNone(next) || Option.isNone(after)) return own
    const days = yield* ownPickups(next.value, after.value.days).pipe(
      Effect.catchTag("CollectorUnavailable", (error) => Effect.as(warnDown(error), []))
    )
    return Option.orElse(Option.map(Arr.last(days), (pickup) => pickup.date), () => own)
  })

  /**
   * A calendar as the answer reads it. In January in Amsterdam, an address with no day at all (no dated and no
   * undated schedule) at a collector that keeps no history across New Year (`emptyInJanuary`) is one collection
   * Kliko cannot date (`empty_in_january`), never a home without kerbside pickups. Decided here, when the question
   * is answered, never when the cache is filled: a window cached empty on 31 December reads as unknown on 1 January,
   * one cached on 31 January as before on 1 February, and a stale window in an outage alike.
   */
  const asAnswered = (collector: WasteCollector, schedules: ReadonlyArray<PickupSchedule>) =>
    Effect.map(PlainDate.today(), (today): ReadonlyArray<PickupSchedule> =>
      collector.emptyInJanuary === true && PlainDate.toParts(today).month === 1 &&
        !Arr.some(schedules, (s) => s.unresolved !== undefined || Arr.isReadonlyArrayNonEmpty(s.dates))
        ? [unresolvedSchedule(PickupType.PickupType.cases.Unknown.make({ text: EMPTY_IN_JANUARY }), "empty_in_january")]
        : schedules)

  /**
   * `no_bin_day_confirmed` (`Coverage.treeDayOnly`): one undated schedule for a home in a municipality that declares it,
   * whose calendar lists no regular bin day from today on (a kerbside type other than the Christmas tree). Other dated
   * types (the tree, a drop-off, a type Kliko does not know) do not count as bins. Left out only where an
   * `empty_in_january` already says Kliko knows no collection at the address: an undated schedule about one type
   * says nothing about the other bins, so it keeps this one. Read from the home's own calendar from today to a year ahead,
   * never from the asked range, so a bin day after the asked days keeps it away. Days before today are not counted:
   * the collector's calendar may list from today only, so a calendar cached days ago answers as a fresh one does, and
   * a home whose tree day has passed (no day left at all) still gets it. Decided when the question is answered, from
   * the registry, never stored.
   */
  const noBinDayOf = (at: Located, schedules: ReadonlyArray<PickupSchedule>) =>
    Effect.map(PlainDate.today(), (today): ReadonlyArray<PickupSchedule> => {
      const declared = Arr.some(collectors, (c) =>
        c.id === at.collector.id && Arr.some(c.coverage.treeDayOnly ?? [], (t) => t.municipality.code === at.municipality.code))
      const binDayAhead = Arr.some(schedules, (s) =>
        PickupType.isKerbside(s.type) && !PickupType.PickupType.guards.Tree(s.type) && Arr.some(s.dates, (d) => d >= today))
      return declared && !binDayAhead && !Arr.some(schedules, (s) => s.unresolved === "empty_in_january")
        ? [unresolvedSchedule(PickupType.PickupType.cases.Unknown.make({ text: NO_BIN_DAY_CONFIRMED }), "no_bin_day_confirmed")]
        : []
    })

  const unresolvedOf = Effect.fn("Calendar.unresolvedOf")(function*(q: Asked, asked: DateRange | undefined) {
    const days = yield* year
    const next = yield* nextReached(q, asked)
    const theirs = yield* Option.match(next, {
      onNone: () => Effect.succeed<ReadonlyArray<PickupSchedule>>([]),
      onSome: (l) =>
        Effect.flatMap(byId(l.collector.id), (c) => Effect.flatMap(c.schedules({ addressId: l.address.id, ...days, municipality: l.municipality }), (s) => asAnswered(c, s))).pipe(
          Effect.catchTag("CollectorUnavailable", (error) => Effect.as(warnDown(error), []))
        )
    })
    // The same window as knownUntil, so the cache answers both from one entry.
    const own = yield* ownYearFor(q, asked)
    const answered: ReadonlyArray<PickupSchedule> = Option.isSome(own) ? yield* asAnswered(yield* byId(q.at.collector.id), own.value) : []
    const mine = Option.isSome(own) ? [...answered, ...yield* noBinDayOf(q.at, answered)] : answered
    return Arr.dedupeWith(
      Arr.flatMap([...mine, ...theirs], (schedule): ReadonlyArray<UnresolvedSchedule> =>
        schedule.unresolved === undefined ? [] : [{ type: schedule.type, reason: schedule.unresolved }]),
      (a: UnresolvedSchedule, b: UnresolvedSchedule) => PickupType.equals(a.type, b.type) && a.reason === b.reason
    )
  })

  /** `Calendar.uncarried`: the registry's notes for the located municipality, less those the home's days answer. */
  const uncarriedOf = (at: Located): Effect.Effect<ReadonlyArray<string>> => {
    const declared: ReadonlyArray<Uncarried> = Arr.flatMap(collectors, (c: WasteCollector): ReadonlyArray<Uncarried> =>
      c.id === at.collector.id ? c.coverage.uncarried ?? [] : [])
    const rules = Arr.filter(declared, (u) => u.municipality.code === at.municipality.code)
    if (!Arr.isReadonlyArrayNonEmpty(rules)) return Effect.succeed([])
    // The same window as knownUntil, so the cache answers all three from one entry. A collector that cannot answer
    // leaves every note in: Kliko then knows no day.
    return Effect.map(Effect.orElseSucceed(ownYear(at), () => Option.none()), (own) => {
      const dated = Arr.flatMap(Option.getOrElse(own, () => []), (s) => Arr.isReadonlyArrayNonEmpty(s.dates) ? [PickupType.key(s.type)] : [])
      return Arr.dedupe(Arr.map(Arr.filter(rules, (rule) => !Arr.some(rule.types, (type) => Arr.contains(dated, type))), (rule) => rule.note))
    })
  }

  /** The next collector's note, when the range reaches its days and its calendar lists some addresses only there. */
  const nextPartialOf = (q: Asked, asked: DateRange): Effect.Effect<Option.Option<NextPartial>, InvalidParameters> =>
    Effect.map(nextReached(q, asked), (next) =>
      Option.flatMap(Option.fromNullishOr(q.at.handover), (handover) =>
        Option.flatMap(next, (at) =>
          Option.map(Option.fromNullishOr(at.partial), ({ note }) => ({
            collector: at.collector.name,
            from: PlainDate.addDays(handover.lastDay, 1),
            note
          })))))

  const answerOf = (q: Asked, range: DateRange, parts: ReadonlyArray<Part>) =>
    Effect.gen(function*() {
      return {
        range,
        pickups: Arr.sort(Arr.flatMap(parts, (part) => part.pickups), byDateThenType),
        gaps: gapsOf(parts),
        knownUntil: yield* knownUntilOf(q, range),
        unresolved: yield* unresolvedOf(q, range),
        nextPartial: yield* nextPartialOf(q, range),
        uncarried: yield* uncarriedOf(q.at)
      } satisfies Answer
    })

  const answer = Effect.fn("Calendar.answer")(function*(at: Located, range: DateRange) {
    const checked = yield* checkRange(range)
    const q = yield* ask(at)
    return yield* answerOf(q, checked, yield* partsFor(q, checked))
  })

  /** Pieces in date order until one holds a wanted pickup: later pieces (the next collector's) are not asked. */
  const scanNext = (q: Asked, wanted: (pickup: Pickup) => boolean) =>
    Effect.flatMap(Effect.flatMap(year, (days) => piecesFor(q.at, days)), (pieces) =>
      Effect.reduce(
        pieces,
        (): Scan => ({ parts: [], found: Option.none() }),
        (scan, piece): Effect.Effect<Scan, CalendarError> =>
          Option.isSome(scan.found)
            ? Effect.succeed(scan)
            : Effect.map(partOf(q, piece), (part) => ({ parts: [...scan.parts, part], found: Arr.findFirst(part.pickups, wanted) }))
      ))

  const wantedOf = (type: PickupType.PickupType | undefined) => (pickup: Pickup) =>
    // Without a type, "next pickup" means the next kerbside collection.
    type === undefined ? PickupType.isKerbside(pickup.type) : PickupType.answers(pickup.type, type)

  const toUpcoming = (today: PlainDate.PlainDate) => (pickup: Pickup): UpcomingPickup => ({
    ...pickup,
    daysFromToday: PlainDate.daysBetween(today, pickup.date)
  })

  const answerNext = Effect.fn("Calendar.answerNext")(function*(at: Located, type?: PickupType.PickupType | undefined) {
    const today = yield* PlainDate.today()
    const q = yield* ask(at)
    const scan = yield* scanNext(q, wantedOf(type))
    // The question's days: up to the next pickup, or the year when there is none.
    const range = { from: today, to: Option.getOrElse(Option.map(scan.found, (p) => p.date), () => PlainDate.addDays(today, MAX_RANGE_DAYS)) }
    const trimmed = Arr.map(scan.parts, (part): Part => ({ ...part, pickups: Arr.filter(part.pickups, (p) => p.date <= range.to) }))
    return { next: Option.map(scan.found, toUpcoming(today)), answer: yield* answerOf(q, range, trimmed) }
  })

  const pickups = Effect.fn("Calendar.pickups")(function*(at: Located, range: DateRange) {
    const checked = yield* checkRange(range)
    const q = yield* ask(at)
    return Arr.sort(yield* strict(yield* partsFor(q, checked)), byDateThenType)
  })

  const upcoming = Effect.fn("Calendar.upcoming")(function*(
    at: Located,
    options: { readonly days: number; readonly types?: ReadonlyArray<PickupType.PickupType> | undefined }
  ) {
    const days = yield* checkDays(options.days)
    const today = yield* PlainDate.today()
    const all = yield* pickups(at, { from: today, to: PlainDate.addDays(today, days) })
    const wanted = options.types
    return Arr.map(
      Arr.filter(all, (pickup) => wanted === undefined || Arr.some(wanted, (type) => PickupType.answers(pickup.type, type))),
      toUpcoming(today)
    )
  })

  const on = Effect.fn("Calendar.on")(function*(at: Located, date: PlainDate.PlainDate) {
    const all = yield* pickups(at, { from: date, to: date })
    return Arr.map(Arr.filter(all, (pickup) => pickup.date === date), (pickup) => pickup.type)
  })

  const next = Effect.fn("Calendar.next")(function*(at: Located, type?: PickupType.PickupType | undefined) {
    const today = yield* PlainDate.today()
    const scan = yield* scanNext(yield* ask(at), wantedOf(type))
    yield* strict(scan.parts)
    return Option.map(scan.found, toUpcoming(today))
  })

  const knownUntil = Effect.fn("Calendar.knownUntil")(function*(at: Located, asked?: DateRange | undefined) {
    return yield* knownUntilOf(yield* ask(at), asked)
  })

  const unresolved = Effect.fn("Calendar.unresolved")(function*(at: Located, asked?: DateRange | undefined) {
    return yield* unresolvedOf(yield* ask(at), asked)
  })

  return Calendar.of({
    collectors: Arr.map(collectors, (collector) => ({ id: collector.id, name: collector.name, coverage: collector.coverage })),
    resolve,
    pickups,
    upcoming,
    on,
    next,
    knownUntil,
    unresolved,
    answer,
    answerNext,
    uncarried: uncarriedOf
  })
})

/**
 * The calendar over these collectors. Each collector and the `Locator` are
 * wrapped in the `ResponseCache` below the layer (`ResponseCache.layerNone`
 * for none).
 */
export const layer = <R>(
  collectors: Effect.Effect<Arr.NonEmptyReadonlyArray<WasteCollector>, never, R>
): Layer.Layer<Calendar, never, R | ResponseCache | Locator> =>
  Layer.effect(Calendar, Effect.flatMap(collectors, make))

/** The calendar over these collectors, given as values (handy in tests). */
export const layerOf = (
  ...collectors: Arr.NonEmptyReadonlyArray<WasteCollector>
): Layer.Layer<Calendar, never, ResponseCache | Locator> => layer(Effect.succeed(collectors))
