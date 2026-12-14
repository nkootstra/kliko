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
 * Days no collector in Kliko holds are reported by `uncovered`, never shown as
 * "no pickups".
 */
import * as Arr from "effect/Array"
import * as Context from "effect/Context"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Record from "effect/Record"
import { type Address, type AddressInput, type AddressQuery, toQuery } from "./Address.ts"
import { type Coverage, isWithin, notFoundFor, pendingOf, selectAddress, type WasteCollector, type Window, windowOf } from "./Collector.ts"
import {
  type AddressNotFound,
  type AmbiguousAddress,
  type CalendarError,
  type CollectorUnavailable,
  InvalidParameters,
  NotCovered,
  type ResolveError
} from "./errors.ts"
import { Locator } from "./Locator.ts"
import type { Municipality, PendingStart, PreviousCollector } from "./Municipality.ts"
import type { Pickup, PickupSchedule, UnresolvedSchedule, UpcomingPickup } from "./PickupSchedule.ts"
import * as PickupType from "./PickupType.ts"
import * as PlainDate from "./PlainDate.ts"
import { ResponseCache } from "./ResponseCache.ts"

/** The most days any range question accepts (a year and a day, for leap years). */
export const MAX_RANGE_DAYS = 366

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
  Switches: { readonly lastDay: PlainDate.PlainDate; readonly id: string; readonly to: string }
  Ends: { readonly lastDay: PlainDate.PlainDate; readonly to: string }
}>
export const UpcomingHandover = Data.taggedEnum<UpcomingHandover>()

/**
 * Days of a question no collector in Kliko answers for. `BeforeStart`: before
 * the located collector's first day, with no collector in Kliko before it.
 * `AfterLastDay`: after its last day, when `next` (who collects then) is not in
 * Kliko or does not know the address.
 */
export type Uncovered = Data.TaggedEnum<{
  BeforeStart: {
    readonly days: DateRange
    readonly firstDay: PlainDate.PlainDate
    readonly collector: string
    /** Who collects until then, when the registry names it. */
    readonly previous?: PreviousCollector | undefined
  }
  AfterLastDay: { readonly days: DateRange; readonly lastDay: PlainDate.PlainDate; readonly next: string }
}>
export const Uncovered = Data.taggedEnum<Uncovered>()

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
   * The last day the collector has published pickups for, looking a year
   * ahead; `None` when it has published nothing for this address. Collectors
   * publish next year's calendar late in the year, so "no pickup after this
   * date" means "not published yet", not "no collection".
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
  /** The days of a range no collector in Kliko answers for: never "no pickups", always someone else's. */
  readonly uncovered: (at: Located, range: DateRange) => Effect.Effect<ReadonlyArray<Uncovered>, CalendarError>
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

/**
 * Asks the collectors that serve the address's municipality (normally one)
 * in turn until one knows the address. A miss or an outage moves on to the
 * next; an answer, an ambiguous address or bad input stops the search. If
 * every collector missed, an outage among them outranks "not found", because
 * the collector that was down may serve the address.
 */
const findAcross = (
  collectors: Arr.NonEmptyReadonlyArray<readonly [WasteCollector, Municipality]>,
  query: AddressQuery
): Effect.Effect<Located, AddressNotFound | AmbiguousAddress | CollectorUnavailable> => {
  type Found = Effect.Effect<Located, AddressNotFound | AmbiguousAddress | CollectorUnavailable>
  const attempt = ([collector, municipality]: readonly [WasteCollector, Municipality]): Found =>
    collector.findAddresses(query).pipe(
      Effect.flatMap((candidates) => selectAddress(query, candidates)),
      Effect.map((address): Located => ({
        collector: {
          id: collector.id,
          name: collector.name,
          ...(collector.attribution === undefined ? {} : { attribution: collector.attribution })
        },
        address,
        municipality,
        query
      }))
    )
  const [first, ...rest] = collectors
  return Arr.reduce(rest, attempt(first), (previous, collector) =>
    previous.pipe(
      Effect.catchTags({
        AddressNotFound: (missed) => attempt(collector).pipe(Effect.catchTag("AddressNotFound", () => Effect.fail(missed))),
        CollectorUnavailable: (down) => attempt(collector).pipe(Effect.catchTag("AddressNotFound", () => Effect.fail(down)))
      })
    ))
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
  const problems = [
    ...Arr.map(duplicates(ids), (id) => `collector id "${id}" is registered twice`),
    ...shared,
    ...dated("hands over", (coverage) => coverage.handovers ?? []),
    ...dated("starts", (coverage) => coverage.starts ?? []),
    ...emptyWindows,
    ...doublePrevious
  ]
  return Arr.isReadonlyArrayNonEmpty(problems)
    ? Effect.die(new InvalidParameters({ message: `Calendar registry: ${Arr.join(problems, "; ")}` }))
    : Effect.void
}

export const make = Effect.fn("Calendar.make")(function*(collectors: Arr.NonEmptyReadonlyArray<WasteCollector>) {
  yield* checkRegistry(collectors)
  const cache = yield* ResponseCache
  const locator = cache.wrapLocator(yield* Locator)
  const cached = Arr.map(collectors, cache.wrap)
  const byId = (id: string): Effect.Effect<WasteCollector, InvalidParameters> =>
    Option.match(Arr.findFirst(cached, (collector) => collector.id === id), {
      onSome: Effect.succeed,
      onNone: () => Effect.fail(new InvalidParameters({ message: `No collector "${id}" in this calendar` }))
    })

  /** The handover ahead of a collector in a municipality, and whether Kliko answers for the next collector then. */
  const handoverOf = (collectorId: string, municipality: Municipality): Option.Option<UpcomingHandover> =>
    Option.flatMap(Arr.findFirst(collectors, (c) => c.id === collectorId), (collector) =>
      Option.map(
        Arr.findFirst(collector.coverage.handovers ?? [], (h) => h.municipality.code === municipality.code),
        (h): UpcomingHandover => {
          const next = Arr.findFirst(collectors, (c) =>
            c.id !== collector.id && Arr.some(c.coverage.served, (m) => m.code === municipality.code) &&
            Option.contains(windowOf(c.coverage, municipality).firstDay, PlainDate.addDays(h.lastDay, 1)))
          return Option.match(next, {
            onNone: () => UpcomingHandover.Ends({ lastDay: h.lastDay, to: h.to }),
            onSome: (c) => UpcomingHandover.Switches({ lastDay: h.lastDay, id: c.id, to: c.name })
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
      const at = yield* findAcross(serving, query)
      return Option.match(handoverOf(at.collector.id, at.municipality), {
        onNone: () => at,
        onSome: (handover): Located => ({ ...at, handover })
      })
    }
    // None yet, but one starts later with none before it in Kliko: it answers, with its days from its first day
    // only, and every earlier day reported as uncovered (never as "no pickups").
    const pending = Arr.getSomes(Arr.map(routes, ([collector, m]) =>
      Option.map(notStarted(collector.coverage, m, today), (first) => [collector, m, first] as const)))
    if (Arr.isReadonlyArrayNonEmpty(pending)) {
      const at = yield* findAcross(Arr.map(pending, ([c, m]): readonly [WasteCollector, Municipality] => [c, m]), query)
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
   * The address at the next collector of a switch, looked up with the same query. Not found or ambiguous there:
   * `None`, and its days are reported as uncovered. An outage fails, as any collector's would.
   */
  const nextOf = (at: Located): Effect.Effect<Option.Option<Located>, CollectorUnavailable | InvalidParameters> => {
    const handover = at.handover
    if (handover === undefined) return Effect.succeed(Option.none())
    return UpcomingHandover.$match(handover, {
      Ends: () => Effect.succeed(Option.none<Located>()),
      Switches: ({ id }) =>
        Effect.flatMap(byId(id), (collector) =>
          findAcross([[collector, at.municipality]], at.query).pipe(
            Effect.map(Option.some),
            Effect.catchTags({
              AddressNotFound: () => Effect.succeed(Option.none<Located>()),
              AmbiguousAddress: () => Effect.succeed(Option.none<Located>())
            })
          ))
    })
  }

  /** One collector's own pickups for an address within a range, the range already inside its window. */
  const ownPickups = (at: Located, days: DateRange) =>
    Effect.flatMap(byId(at.collector.id), (collector) =>
      Effect.map(
        collector.schedules({ addressId: at.address.id, from: days.from, to: days.to }),
        (schedules) => Arr.filter(flatten(schedules), (pickup) => days.from <= pickup.date && pickup.date <= days.to)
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

  /** One piece's pickups, sorted: the next collector is asked only for a `Next` piece. */
  const piecePickups = (at: Located, piece: Piece) =>
    Effect.map(
      Piece.$match(piece, {
        Own: ({ days }) => ownPickups(at, days),
        Next: ({ days }) =>
          Effect.flatMap(nextOf(at), Option.match({
            onNone: () => Effect.succeed<ReadonlyArray<Pickup>>([]),
            onSome: (next) => ownPickups(next, days)
          })),
        Nobody: () => Effect.succeed<ReadonlyArray<Pickup>>([])
      }),
      (list) => Arr.sort(list, byDateThenType)
    )

  /** Whether a question's range reaches the next collector's days. */
  const reachesNext = (at: Located, asked: DateRange | undefined) =>
    asked === undefined
      ? Effect.succeed(false)
      : Effect.map(piecesFor(at, asked), Arr.some(Piece.$is("Next")))

  const pickups = Effect.fn("Calendar.pickups")(function*(at: Located, range: DateRange) {
    const pieces = yield* piecesFor(at, yield* checkRange(range))
    // Each day from the collector whose window holds it: the next collector is asked only when the range reaches its days.
    return Arr.flatten(yield* Effect.forEach(pieces, (piece) => piecePickups(at, piece)))
  })

  const uncovered = Effect.fn("Calendar.uncovered")(function*(at: Located, range: DateRange) {
    const pieces = yield* piecesFor(at, yield* checkRange(range))
    const handover = at.handover
    // The collector's start here: pending, or already passed (a past question before it).
    const collector = yield* byId(at.collector.id)
    const start = Option.orElse(
      Option.fromNullishOr(at.start),
      () =>
        Option.map(
          Arr.findFirst(collector.coverage.starts ?? [], (s) => s.municipality.code === at.municipality.code),
          pendingOf
        )
    )
    const afterLast = (days: DateRange, next: string) =>
      Option.match(Option.fromNullishOr(handover), {
        onNone: () => Option.none<Uncovered>(),
        onSome: (h) => Option.some(Uncovered.AfterLastDay({ days, lastDay: h.lastDay, next }))
      })
    const gaps = yield* Effect.forEach(pieces, (piece) =>
      Piece.$match(piece, {
        Own: () => Effect.succeed(Option.none<Uncovered>()),
        Next: ({ days }) =>
          Effect.map(nextOf(at), (next) =>
            Option.isSome(next) || handover === undefined ? Option.none<Uncovered>() : afterLast(days, handover.to)),
        Nobody: ({ days }) =>
          Effect.succeed(
            Option.isSome(start) && days.from < start.value.firstDay
              ? Option.some(Uncovered.BeforeStart({
                days,
                firstDay: start.value.firstDay,
                collector: at.collector.name,
                ...(start.value.previous === undefined ? {} : { previous: start.value.previous })
              }))
              : handover === undefined
              ? Option.none<Uncovered>()
              : afterLast(days, handover.to)
          )
      }))
    return Arr.getSomes(gaps)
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
      Arr.filter(all, (pickup) => wanted === undefined || Arr.some(wanted, (type) => PickupType.equals(type, pickup.type))),
      (pickup): UpcomingPickup => ({ ...pickup, daysFromToday: PlainDate.daysBetween(today, pickup.date) })
    )
  })

  const on = Effect.fn("Calendar.on")(function*(at: Located, date: PlainDate.PlainDate) {
    const all = yield* pickups(at, { from: date, to: date })
    return Arr.map(Arr.filter(all, (pickup) => pickup.date === date), (pickup) => pickup.type)
  })

  const next = Effect.fn("Calendar.next")(function*(at: Located, type?: PickupType.PickupType | undefined) {
    const today = yield* PlainDate.today()
    const pieces = yield* piecesFor(at, { from: today, to: PlainDate.addDays(today, MAX_RANGE_DAYS) })
    // Without a type, "next pickup" means the next kerbside collection.
    const wanted = (pickup: Pickup) =>
      type === undefined ? PickupType.isKerbside(pickup.type) : PickupType.equals(type, pickup.type)
    // Piece by piece, in date order: the next collector is asked only when nothing comes before its days.
    const found = yield* Effect.reduce(pieces, () => Option.none<Pickup>(), (found, piece) =>
      Option.isSome(found) ? Effect.succeed(found) : Effect.map(piecePickups(at, piece), Arr.findFirst(wanted)))
    return Option.map(found, (pickup): UpcomingPickup => ({ ...pickup, daysFromToday: PlainDate.daysBetween(today, pickup.date) }))
  })

  const knownUntil = Effect.fn("Calendar.knownUntil")(function*(at: Located, asked?: DateRange | undefined) {
    const today = yield* PlainDate.today()
    const collector = yield* byId(at.collector.id)
    const window = windowOf(collector.coverage, at.municipality)
    const year = { from: today, to: PlainDate.addDays(today, MAX_RANGE_DAYS) }
    // The same window as unresolved, so the cache answers both from one entry.
    const published = flatten(yield* collector.schedules({ addressId: at.address.id, ...year }))
    const shown = Arr.filter(published, (pickup) => isWithin(window, pickup.date))
    // A collector that publishes past its last day is known through that day, the last it collects.
    const handsOver = Option.filter(window.lastDay, (last) => Arr.some(published, (pickup) => last < pickup.date))
    const own = Option.orElse(handsOver, () => Option.map(Arr.last(shown), (pickup) => pickup.date))
    // Across a switch, the next collector's days are shown, so they are known as far as it publishes them.
    const next = Arr.findFirst(yield* piecesFor(at, year), Piece.$is("Next"))
    if (Option.isNone(next) || !(yield* reachesNext(at, asked))) return own
    const after = Option.isSome(yield* nextOf(at)) ? yield* pickups(at, next.value.days) : []
    return Option.orElse(Option.map(Arr.last(after), (pickup) => pickup.date), () => own)
  })

  const unresolved = Effect.fn("Calendar.unresolved")(function*(at: Located, asked?: DateRange | undefined) {
    const today = yield* PlainDate.today()
    const year = { from: today, to: PlainDate.addDays(today, MAX_RANGE_DAYS) }
    const nextAt = (yield* reachesNext(at, asked)) ? yield* nextOf(at) : Option.none<Located>()
    // The same window as knownUntil, so the cache answers both from one entry.
    const lists = yield* Effect.forEach([Option.some(at), nextAt], (located) =>
      Option.match(located, {
        onNone: () => Effect.succeed<ReadonlyArray<PickupSchedule>>([]),
        onSome: (l) => Effect.flatMap(byId(l.collector.id), (c) => c.schedules({ addressId: l.address.id, ...year }))
      }))
    return Arr.dedupeWith(
      Arr.flatMap(Arr.flatten(lists), (schedule): ReadonlyArray<UnresolvedSchedule> =>
        schedule.unresolved === undefined ? [] : [{ type: schedule.type, reason: schedule.unresolved }]),
      (a: UnresolvedSchedule, b: UnresolvedSchedule) => PickupType.equals(a.type, b.type) && a.reason === b.reason
    )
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
    uncovered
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
