/**
 * The calendar: Reinis's days for the address, read in a session the SDK
 * opens for it, from the same route Reinis's own calendar page reads
 * (`/api/proxy/pickups/calendar`, at most 366 days per request).
 *
 * Each call opens its own session, puts the address in it and confirms it
 * (see `findAddresses.ts`) before reading the calendar, so the days are always
 * those of the address asked for.
 *
 * Every call reads the coming 366 days (today and the 365 after it), whatever
 * range was asked, because only a whole year can tell an address without data
 * from a quiet week:
 *
 * - `noKerbsideRounds`: Reinis says the address has no rounds at the door
 *   (its page: "no fixed collection days; using underground containers? Then
 *   that is right"). No pickups, Reinis's own word.
 * - No day at all and no such word: Reinis has no collection data for the
 *   address (its calendar file answers 503 `FEED_UNAVAILABLE` for the same
 *   addresses). An upstream error ({@link NO_DATA}), never "no pickups".
 *
 * Reinis's route also lists days it has not published: it repeats each
 * round on and on, and says where its published calendar ends
 * (`publishedThrough`) when a range runs past it. Its page shows the days
 * after it as "nog niet gepubliceerd". The SDK drops every day after the
 * earliest `publishedThrough` of the answers it read, so `knownUntil` in the
 * core stops at the last published day. Reinis sends the field only when a
 * range runs past it, and not on every such range: for some homes the year
 * after the coming one comes back without it, asked again too, while the
 * years after that say June 2028 (18 December 2026, 3 of 12 sampled Voorne aan
 * Zee homes). So when the coming year's answer lacks it the SDK also reads the
 * year after ({@link farOf}), which runs past anything published, in place of
 * the first later piece; when that answer lacks it too, at most
 * {@link FURTHER} more years after it, one at a time, stopping at the first
 * that says where the calendar ends. Every day shown is then on or before an
 * end Reinis itself stated. Only when every answer is silent does the SDK fall
 * back to 31 December of the year the window starts in, which Reinis did not
 * state ({@link yearEnd}); a coming year with no published day
 * left is {@link NO_DATA} too. Parts of the range outside the coming year are
 * read in further requests of at most 366 days each.
 *
 * The SDK returns Reinis's events (a day and a stream id); the collector maps
 * streams to types (see `Client.ts`).
 */
import { type Collector, InvalidParameters, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import { type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import type { Chunk, Event } from "../schemas/Wire.ts"
import { enter, keyFromId } from "./findAddresses.ts"
import { MAX_DAYS, type Sessions } from "./session.ts"

export type CalendarError = InvalidParameters | UpstreamError

/** The issue of a calendar Reinis has no published day in for the coming year, without saying the address has no rounds. */
export const NO_DATA = "no collection data for the address"

interface Range {
  readonly from: PlainDate.PlainDate
  readonly to: PlainDate.PlainDate
}

/** A range in pieces of at most {@link MAX_DAYS} days, in order. */
export const piecesOf = (range: Range): ReadonlyArray<Range> =>
  range.from > range.to
    ? []
    : Arr.makeBy(Math.ceil((PlainDate.daysBetween(range.from, range.to) + 1) / MAX_DAYS), (i) => {
      const from = PlainDate.addDays(range.from, i * MAX_DAYS)
      const end = PlainDate.addDays(from, MAX_DAYS - 1)
      return { from, to: end < range.to ? end : range.to }
    })

const byDate = Order.mapInput(PlainDate.Order, (event: Event) => event.date)

/** The earliest `publishedThrough` among the answers, if any carries one. */
export const earliestPublishedThrough = (chunks: ReadonlyArray<Chunk>): Option.Option<PlainDate.PlainDate> =>
  Arr.head(Arr.sort(Arr.getSomes(Arr.map(chunks, (chunk) => chunk.publishedThrough)), PlainDate.Order))

/**
 * The last day to show when not even a range past anything Reinis has
 * published says where its calendar ends: 31 December of the year the
 * window starts in. A guess, not an end Reinis stated: late in December it
 * adds days at most, but from 1 January it reaches a whole year ahead, so for
 * a home published only into January it shows repeats Reinis has not published.
 */
export const yearEnd = (today: PlainDate.PlainDate): PlainDate.PlainDate =>
  PlainDate.lastOfYear(PlainDate.toParts(today).year)

/** The year after the coming one: past anything Reinis publishes, so its answer says where the calendar ends. */
export const farOf = (coming: Range): Range => ({
  from: PlainDate.addDays(coming.to, 1),
  to: PlainDate.addDays(coming.to, MAX_DAYS)
})

/** How many years past the far year are read, one at a time, while every answer is silent about where the calendar ends. */
export const FURTHER = 2

/**
 * Reads the years after `from`, one at a time, until an answer says where the calendar ends or
 * `left` years have been read: the answers in order.
 */
const readFurther = (
  read: (range: Range) => Effect.Effect<Chunk, UpstreamError>,
  from: Range,
  left: number
): Effect.Effect<ReadonlyArray<Chunk>, UpstreamError> =>
  left <= 0
    ? Effect.succeed([])
    : Effect.gen(function*() {
      const next = farOf(from)
      const chunk = yield* read(next)
      if (Option.isSome(chunk.publishedThrough)) return [chunk]
      return [chunk, ...(yield* readFurther(read, next, left - 1))]
    })

/**
 * Reinis's events for an address between two dates (inclusive), each day and
 * stream once, in date order, up to the last day Reinis has published.
 */
export const calendar = (sessions: Sessions) =>
  Effect.fn("Reinis.calendar")(function*(query: Collector.ScheduleQuery): Effect.fn.Return<ReadonlyArray<Event>, CalendarError> {
    yield* Effect.annotateCurrentSpan({ from: query.from, to: query.to })
    if (query.from > query.to) {
      return yield* new InvalidParameters({ message: `The range starts (${query.from}) after it ends (${query.to})` })
    }
    const key = yield* keyFromId(query.addressId)
    const today = yield* PlainDate.today()
    const session = yield* sessions
    const entered = yield* enter(session, key)
    // Found before, so a home Reinis no longer knows is not "no pickups": the calendar can't be read.
    if (Option.isNone(entered)) {
      return yield* new UpstreamDecodeError({ operation: "calendar", issue: "Reinis no longer knows this address", reason: "addressGone" })
    }
    const read = (range: Range) => session.calendar(entered.value.addressId, range)
    const coming: Range = { from: today, to: PlainDate.addDays(today, MAX_DAYS - 1) }
    const year = yield* read(coming)
    if (year.noKerbsideRounds) {
      if (Arr.isReadonlyArrayNonEmpty(year.events)) {
        return yield* new UpstreamDecodeError({ operation: "calendar", issue: "days for an address without rounds" })
      }
      return []
    }
    // Nothing at all in the coming year: no answer about later days can change that.
    if (!Arr.isReadonlyArrayNonEmpty(year.events)) {
      return yield* new UpstreamDecodeError({ operation: "calendar", issue: NO_DATA })
    }
    // The parts of the range outside the coming year, one request per piece.
    const before = query.from < today ? piecesOf({ from: query.from, to: Arr.min([query.to, PlainDate.addDays(today, -1)], PlainDate.Order) }) : []
    const pieces = query.to > coming.to
      ? piecesOf({ from: Arr.max([query.from, PlainDate.addDays(coming.to, 1)], PlainDate.Order), to: query.to })
      : []
    const after = Option.match(year.publishedThrough, {
      // The coming year's answer says where the calendar ends: a piece that starts after it holds no
      // day that can be shown (the earliest end wins), so it is not asked for. The Calendar's year runs
      // one day past the 366 Reinis takes at once: this spares that request.
      onSome: (end) => Arr.filter(pieces, (piece) => piece.from <= end),
      // It does not: Reinis sends the end only when a range runs past it. The year after the coming one
      // does, so it is read in place of the first later piece (which it covers), or on its own.
      onNone: () => {
        const far = farOf(coming)
        return [far, ...Arr.filter(pieces, (piece) => piece.from > far.to)]
      }
    })
    const others = yield* Effect.forEach([...before, ...after], read)
    const readSoFar: ReadonlyArray<Chunk> = [year, ...others]
    // The far year was read and no answer says where the calendar ends: Reinis leaves the field out of
    // some ranges that run past it, so the years after the far one are asked, until one says.
    const further = Option.isNone(year.publishedThrough) && Option.isNone(earliestPublishedThrough(readSoFar))
      ? yield* readFurther(read, farOf(coming), FURTHER)
      : []
    const chunks: ReadonlyArray<Chunk> = [...readSoFar, ...further]
    // No answer said where the calendar ends: only the year the window starts in is shown.
    const horizon = Option.getOrElse(earliestPublishedThrough(chunks), () => yearEnd(today))
    const published = (event: Event) => event.date <= horizon
    if (!Arr.some(year.events, published)) {
      return yield* new UpstreamDecodeError({ operation: "calendar", issue: NO_DATA })
    }
    const inRange = Arr.filter(
      Arr.flatMap(chunks, (chunk) => chunk.events),
      (event) => event.date >= query.from && event.date <= query.to && published(event)
    )
    return Arr.sort(Arr.dedupeWith(inRange, (a, b) => a.date === b.date && a.stream === b.stream), byDate)
  })
