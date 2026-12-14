/**
 * The questions people ask, answered over every registered collector:
 * which address is this, what is collected when, what is next.
 *
 * `resolve` routes an address by its municipality. The `Locator` says which
 * municipality the postcode is in, and only the collector whose coverage
 * lists that municipality is asked. Coverage is an allowlist: a municipality
 * no collector serves is `NotCovered`, and a locator outage is an outage.
 * Kliko never falls back to asking every collector, so an address only ever
 * reaches the provider that serves it.
 *
 * Coverage can be dated (`starts`, `handovers`): a collector answers for a
 * municipality only within its window, so on a switch day the next collector
 * answers and the last one stops, at midnight in Amsterdam, with no merge.
 */
import * as Arr from "effect/Array"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Record from "effect/Record"
import { type Address, type AddressInput, type AddressQuery, toQuery } from "./Address.ts"
import { type Coverage, isWithin, notFoundFor, selectAddress, type WasteCollector, type Window, windowOf } from "./Collector.ts"
import { type CalendarError, InvalidParameters, NotCovered, type ResolveError } from "./errors.ts"
import { Locator } from "./Locator.ts"
import type { Municipality } from "./Municipality.ts"
import type { Pickup, PickupSchedule, UnresolvedSchedule, UpcomingPickup } from "./PickupSchedule.ts"
import * as PickupType from "./PickupType.ts"
import * as PlainDate from "./PlainDate.ts"
import { ResponseCache } from "./ResponseCache.ts"

/** The most days any range question accepts (a year and a day, for leap years). */
export const MAX_RANGE_DAYS = 366

/** The longest range `pickups` takes: two calendar years, from today through next year's end at most. */
export const MAX_PICKUPS_RANGE_DAYS = 731

/**
 * The collector hands the municipality over on a known day: its pickups stop
 * after `lastDay`, and who collects from the day after.
 */
export interface UpcomingHandover {
  readonly lastDay: PlainDate.PlainDate
  /** Who collects from the day after: the next collector's name in Kliko when `answered`. */
  readonly to: string
  /** Whether Kliko answers with the next collector's calendar from the day after `lastDay`. */
  readonly answered: boolean
}

/** An address, the collector that serves it, and the served municipality it was found under. */
export interface Located {
  readonly collector: Pick<WasteCollector, "id" | "name" | "attribution">
  readonly address: Address
  readonly municipality: Municipality
  /** Present when the collector hands this municipality over on a known day. */
  readonly handover?: UpcomingHandover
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
  /** Every pickup between two dates (inclusive), sorted by date then type. */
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
   */
  readonly knownUntil: (at: Located) => Effect.Effect<Option.Option<PlainDate.PlainDate>, CalendarError>
  /**
   * Collections the collector lists for this address whose dates Kliko cannot
   * work out (a 4-weekly route without a start week, say), one per type and
   * reason. They are never pickups: the calendar is incomplete for these types,
   * whatever `knownUntil` says.
   */
  readonly unresolved: (at: Located) => Effect.Effect<ReadonlyArray<UnresolvedSchedule>, CalendarError>
}>()("@kliko/core/Calendar") {}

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
): Effect.Effect<Located, ResolveError> => {
  const attempt = ([collector, municipality]: readonly [WasteCollector, Municipality]): Effect.Effect<Located, ResolveError> =>
    collector.findAddresses(query).pipe(
      Effect.flatMap((candidates) => selectAddress(query, candidates)),
      Effect.map((address): Located => ({
        collector: {
          id: collector.id,
          name: collector.name,
          ...(collector.attribution === undefined ? {} : { attribution: collector.attribution })
        },
        address,
        municipality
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

/** The first of the municipalities the coverage serves. */
const servedOf = (coverage: Coverage, municipalities: ReadonlyArray<Municipality>): Option.Option<Municipality> =>
  Arr.findFirst(coverage.served, (served) => Arr.some(municipalities, (m) => m.code === served.code))

/** The handover of a municipality whose last day is before today: the collector no longer serves it. */
const handedOver = (coverage: Coverage, municipality: Municipality, today: PlainDate.PlainDate) =>
  Arr.findFirst(coverage.handovers ?? [], (h) => h.municipality.code === municipality.code && h.lastDay < today)

/** The first day of a municipality the collector starts serving after today: it does not serve it yet. */
const notStarted = (coverage: Coverage, municipality: Municipality, today: PlainDate.PlainDate) =>
  Option.filter(windowOf(coverage, municipality).firstDay, (first) => today < first)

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
          reason: excluded.reason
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
  return Option.match(Option.orElse(pairing(a, b), () => pairing(b, a)), {
    onNone: () => [
      `municipality ${code} is served by two collectors ("${a.collector.id}", "${b.collector.id}") ` +
      "without a switch: one must hand it over the day before the other starts"
    ],
    onSome: ({ after, before, first, last }) =>
      PlainDate.addDays(last, 1) === first
        ? []
        : [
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
    ...emptyWindows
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
            onNone: () => ({ lastDay: h.lastDay, to: h.to, answered: false }),
            onSome: (c) => ({ lastDay: h.lastDay, to: c.name, answered: true })
          })
        }
      ))

  const resolve = Effect.fn("Calendar.resolve")(function*(input: AddressInput) {
    const query = yield* toQuery(input)
    const municipalities = yield* locator.municipalities(query.postCode)
    if (!Arr.isReadonlyArrayNonEmpty(municipalities)) return yield* notFoundFor(query)
    const today = yield* PlainDate.today()
    const routes = Arr.getSomes(Arr.map(cached, (collector) =>
      Option.map(servedOf(collector.coverage, municipalities), (m) => [collector, m] as const)))
    // Only the collector whose window holds today answers: never one past its last day, never one before its first.
    const serving = Arr.filter(routes, ([collector, m]) => isWithin(windowOf(collector.coverage, m), today))
    if (!Arr.isReadonlyArrayNonEmpty(serving)) {
      // Past its last day: say who collects now, never "no pickups".
      const gone = Arr.findFirst(routes, ([collector, m]) =>
        Option.map(handedOver(collector.coverage, m, today), (h) =>
          new NotCovered({
            postCode: query.postCode,
            municipality: m.name,
            collector: h.to,
            reason: `${collector.name} collected in ${m.name} until ${h.lastDay}; ${h.to} collects there now. ` +
              `Kliko answers for ${m.name} again once ${h.to}'s calendar there is verified.`
          })))
      // Before its first day: say when Kliko starts answering, never the new collector's days ahead of time.
      const coming = Arr.findFirst(routes, ([collector, m]) =>
        Option.map(notStarted(collector.coverage, m, today), (first) =>
          new NotCovered({
            postCode: query.postCode,
            municipality: m.name,
            collector: collector.name,
            startsOn: first,
            reason: `${collector.name} collects in ${m.name} from ${first}; Kliko answers from then.`
          })))
      return yield* Option.getOrElse(
        Option.orElse(gone, () => coming),
        () => notCovered(collectors, query.postCode, municipalities)
      )
    }
    const at = yield* findAcross(serving, query)
    return Option.match(handoverOf(at.collector.id, at.municipality), {
      onNone: () => at,
      onSome: (handover): Located => ({ ...at, handover })
    })
  })

  const pickups = Effect.fn("Calendar.pickups")(function*(
    at: Located,
    range: { readonly from: PlainDate.PlainDate; readonly to: PlainDate.PlainDate }
  ) {
    if (range.from > range.to) {
      return yield* new InvalidParameters({ message: `The range starts (${range.from}) after it ends (${range.to})` })
    }
    if (PlainDate.daysBetween(range.from, range.to) > MAX_PICKUPS_RANGE_DAYS) {
      return yield* new InvalidParameters({ message: `The range may span at most ${MAX_PICKUPS_RANGE_DAYS} days` })
    }
    const collector = yield* byId(at.collector.id)
    // Only the collector's own window is shown: none of its days before it starts or after it hands over,
    // because those are not the days residents get.
    const window = clamp(windowOf(collector.coverage, at.municipality), range)
    if (Option.isNone(window)) return []
    const { from, to } = window.value
    const schedules = yield* collector.schedules({ addressId: at.address.id, from, to })
    return Arr.filter(flatten(schedules), (pickup) => from <= pickup.date && pickup.date <= to)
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
    const all = yield* upcoming(at, { days: MAX_RANGE_DAYS, types: type === undefined ? undefined : [type] })
    // Without a type, "next pickup" means the next kerbside collection.
    return type === undefined ? Arr.findFirst(all, (p) => PickupType.isKerbside(p.type)) : Arr.head(all)
  })

  const knownUntil = Effect.fn("Calendar.knownUntil")(function*(at: Located) {
    const today = yield* PlainDate.today()
    const collector = yield* byId(at.collector.id)
    const window = windowOf(collector.coverage, at.municipality)
    // The same window as unresolved, so the cache answers both from one entry.
    const published = flatten(
      yield* collector.schedules({ addressId: at.address.id, from: today, to: PlainDate.addDays(today, MAX_RANGE_DAYS) })
    )
    const shown = Arr.filter(published, (pickup) => isWithin(window, pickup.date))
    // A collector that publishes past its last day is known through that day, the last it collects.
    const handsOver = Option.filter(window.lastDay, (last) => Arr.some(published, (pickup) => last < pickup.date))
    return Option.orElse(handsOver, () => Option.map(Arr.last(shown), (pickup) => pickup.date))
  })

  const unresolved = Effect.fn("Calendar.unresolved")(function*(at: Located) {
    const today = yield* PlainDate.today()
    const collector = yield* byId(at.collector.id)
    // The same window as knownUntil, so the cache answers both from one entry.
    const schedules = yield* collector.schedules({ addressId: at.address.id, from: today, to: PlainDate.addDays(today, MAX_RANGE_DAYS) })
    return Arr.dedupeWith(
      Arr.flatMap(schedules, (schedule): ReadonlyArray<UnresolvedSchedule> =>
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
    unresolved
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
