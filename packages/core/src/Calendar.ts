/**
 * The questions people ask, answered over every registered collector:
 * which address is this, what is collected when, what is next.
 *
 * `resolve` routes an address to the collector that serves it by asking
 * each in turn: the first that knows the address wins. A collector that is
 * down does not stop the search, but if no collector found the address and
 * one was down, that outage is the answer, since it may serve the address.
 */
import * as Arr from "effect/Array"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import { type Address, type AddressInput, type AddressQuery, toQuery } from "./Address.ts"
import { selectAddress, type WasteCollector } from "./Collector.ts"
import { type CalendarError, InvalidParameters, type ResolveError } from "./errors.ts"
import type { Pickup, PickupSchedule, UpcomingPickup } from "./PickupSchedule.ts"
import * as PickupType from "./PickupType.ts"
import * as PlainDate from "./PlainDate.ts"
import { ResponseCache } from "./ResponseCache.ts"

/** The most days any range question accepts (a year and a day, for leap years). */
export const MAX_RANGE_DAYS = 366

/** An address and the collector that serves it. */
export interface Located {
  readonly collector: Pick<WasteCollector, "id" | "name">
  readonly address: Address
}

export class Calendar extends Context.Service<Calendar, {
  /** The registered collectors, in the order `resolve` asks them. */
  readonly collectors: Arr.NonEmptyReadonlyArray<Pick<WasteCollector, "id" | "name">>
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
  /** The next pickup from today (inclusive) of `type`, or of any type, within a year. */
  readonly next: (
    at: Located,
    type?: PickupType.PickupType | undefined
  ) => Effect.Effect<Option.Option<UpcomingPickup>, CalendarError>
}>()("@kliko/core/Calendar") {}

const byDateThenType: Order.Order<Pickup> = Order.combine(
  Order.mapInput(PlainDate.Order, (pickup: Pickup) => pickup.date),
  Order.mapInput(PickupType.Order, (pickup: Pickup) => pickup.type)
)

/** Flattens grouped schedules into single pickups, sorted by date then type. */
export const flatten = (schedules: ReadonlyArray<PickupSchedule>): ReadonlyArray<Pickup> =>
  Arr.sort(
    Arr.flatMap(schedules, (schedule) => Arr.map(schedule.dates, (date): Pickup => ({ date, type: schedule.type }))),
    byDateThenType
  )

const checkDays = (days: number): Effect.Effect<number, InvalidParameters> =>
  Number.isInteger(days) && days >= 0 && days <= MAX_RANGE_DAYS
    ? Effect.succeed(days)
    : Effect.fail(new InvalidParameters({ message: `days must be a whole number from 0 to ${MAX_RANGE_DAYS}, got ${days}` }))

/**
 * Asks each collector in turn until one knows the address. A miss or an
 * outage moves on to the next; an answer, an ambiguous address or bad input
 * stops the search. If every collector missed, an outage among them outranks
 * "not found", because the collector that was down may serve the address.
 */
const findAcross = (
  collectors: Arr.NonEmptyReadonlyArray<WasteCollector>,
  query: AddressQuery
): Effect.Effect<Located, ResolveError> => {
  const attempt = (collector: WasteCollector): Effect.Effect<Located, ResolveError> =>
    collector.findAddresses(query).pipe(
      Effect.flatMap((candidates) => selectAddress(query, candidates)),
      Effect.map((address): Located => ({ collector: { id: collector.id, name: collector.name }, address }))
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

export const make = Effect.fn("Calendar.make")(function*(collectors: Arr.NonEmptyReadonlyArray<WasteCollector>) {
  const cache = yield* ResponseCache
  const cached = Arr.map(collectors, cache.wrap)
  const byId = (id: string): Effect.Effect<WasteCollector, InvalidParameters> =>
    Option.match(Arr.findFirst(cached, (collector) => collector.id === id), {
      onSome: Effect.succeed,
      onNone: () => Effect.fail(new InvalidParameters({ message: `No collector "${id}" in this calendar` }))
    })

  const resolve = Effect.fn("Calendar.resolve")(function*(input: AddressInput) {
    const query = yield* toQuery(input)
    return yield* findAcross(cached, query)
  })

  const pickups = Effect.fn("Calendar.pickups")(function*(
    at: Located,
    range: { readonly from: PlainDate.PlainDate; readonly to: PlainDate.PlainDate }
  ) {
    if (range.from > range.to) {
      return yield* new InvalidParameters({ message: `The range starts (${range.from}) after it ends (${range.to})` })
    }
    const collector = yield* byId(at.collector.id)
    const schedules = yield* collector.schedules({ addressId: at.address.id, ...range })
    return flatten(schedules)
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
    return Arr.head(all)
  })

  return Calendar.of({
    collectors: Arr.map(collectors, (collector) => ({ id: collector.id, name: collector.name })),
    resolve,
    pickups,
    upcoming,
    on,
    next
  })
})

/**
 * The calendar over these collectors, asked in this order. Each is wrapped
 * in the `ResponseCache` below the layer (`ResponseCache.layerNone` for none).
 */
export const layer = <R>(
  first: Effect.Effect<WasteCollector, never, R>,
  ...rest: ReadonlyArray<Effect.Effect<WasteCollector, never, R>>
): Layer.Layer<Calendar, never, R | ResponseCache> =>
  Layer.effect(
    Calendar,
    Effect.gen(function*() {
      const head = yield* first
      const tail = yield* Effect.all(rest)
      return yield* make(Arr.prepend(tail, head))
    })
  )
