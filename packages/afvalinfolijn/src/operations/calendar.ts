/**
 * The calendar, over command 3 (the municipality's streams) and command 4
 * (the address's days), with GSD's ids, asked together.
 *
 * Command 4 answers with a rolling window: the days from today to about a
 * year ahead, not a calendar year the municipality published. In December
 * 2026 Oosterhout's window already ran into January 2028, and Gennep's still
 * listed 2027 days though Dar takes over its collection on 1 January 2027.
 * So the SDK shows days only through 31 December of the last year with
 * December days (a year the window covers to its end), and never the run-over
 * into the next. An answer without any December day is shown as listed. It
 * reports exactly the days listed and never extends a pattern: Bergen (L)'s
 * paper collection ends with 2026, and its 2027 simply has none.
 *
 * Every municipality on the platform has streams. None, or a day whose stream
 * the list lacks, is an answer the SDK cannot read (the ids are not GSD's any
 * more), never "no pickups". No days with streams listed is no pickups.
 */
import { type Collector, InvalidParameters, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Record from "effect/Record"
import { type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import { DaysAnswer, type Entry, StreamsAnswer } from "../schemas/Wire.ts"
import { keyFromId } from "./findAddresses.ts"
import { command, type Requester } from "./request.ts"

export type CalendarError = InvalidParameters | UpstreamError

/** The last day worth showing: 31 December of the last year with December days, if any. */
export const publishedThrough = (dates: ReadonlyArray<PlainDate.PlainDate>): Option.Option<PlainDate.PlainDate> =>
  Option.flatMap(
    Arr.last(Arr.sort(Arr.filter(dates, (d) => PlainDate.toParts(d).month === 12), PlainDate.Order)),
    (d) => PlainDate.fromParts({ year: PlainDate.toParts(d).year, month: 12, day: 31 })
  )

const byDateThenStream: Order.Order<Entry> = Order.combine(
  Order.mapInput(PlainDate.Order, (entry: Entry) => entry.date),
  Order.mapInput(Order.Number, (entry: Entry) => entry.streamId)
)

/**
 * The address's days between two dates (inclusive), each day and stream
 * once, in date order, with the stream's name. Days past the last year
 * listed to its end are left out.
 */
export const calendar = (request: Requester) =>
  Effect.fn("Afvalinfolijn.calendar")(function*(query: Collector.ScheduleQuery): Effect.fn.Return<ReadonlyArray<Entry>, CalendarError> {
    yield* Effect.annotateCurrentSpan({ from: query.from, to: query.to })
    if (query.from > query.to) {
      return yield* new InvalidParameters({ message: `The range starts (${query.from}) after it ends (${query.to})` })
    }
    const key = yield* keyFromId(query.addressId)
    const info = { adm_id: key.municipalityId, adr_id: key.addressId }
    // Independent of each other: asked together, so a cold lookup waits for one round trip, not two.
    const [streams, days] = yield* Effect.all([
      request("streams", command(3, info), StreamsAnswer),
      request("calendar", command(4, info), DaysAnswer)
    ], { concurrency: 2 })
    if (!Arr.isReadonlyArrayNonEmpty(streams.afvalstromen)) {
      return yield* new UpstreamDecodeError({ operation: "streams", issue: "the municipality has no streams" })
    }
    const names = Record.fromEntries(Arr.map(streams.afvalstromen, (s) => [String(s.fra_id), s.fra_name.trim()]))
    const listed = yield* Effect.forEach(days.inzameldagen, (day) =>
      Option.match(Record.get(names, String(day.fra_id)), {
        onNone: () => Effect.fail(new UpstreamDecodeError({ operation: "calendar", issue: "a day names a stream the list lacks" })),
        onSome: (stream) => Effect.succeed<Entry>({ date: day.rtd_datum, stream, streamId: day.fra_id })
      }))
    const through = publishedThrough(Arr.map(listed, (e) => e.date))
    const to = Option.match(through, { onNone: () => query.to, onSome: (end) => (end < query.to ? end : query.to) })
    const inRange = Arr.filter(listed, (entry) => entry.date >= query.from && entry.date <= to)
    return Arr.sort(Arr.dedupeWith(inRange, (a, b) => a.date === b.date && a.streamId === b.streamId), byDateThenStream)
  })
