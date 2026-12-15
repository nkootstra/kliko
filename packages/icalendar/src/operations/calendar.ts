/**
 * The calendar: the result page, then one calendar file per year the range
 * touches and the page links.
 *
 * Publication comes from the page alone. A year it does not link is not
 * published, and is never asked for: the file for it would be an empty
 * calendar, indistinguishable from a home without pickups. A year it links
 * is read whole, and every event in it must fall in that year: a file that
 * holds another year's days (a site answering the current year whatever year
 * is asked, as Edam-Volendam's does) is an error, never a calendar. Cancelled
 * events are dropped; a day listed twice under one name counts once.
 *
 * The SDK reports exactly the days the files list and never extends a
 * pattern. `knownUntil` in the core stops at the last listed day.
 */
import { type Collector, InvalidParameters, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Order from "effect/Order"
import { type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import { keyFromId } from "./findAddresses.ts"
import type { Requester } from "./request.ts"

/** One collection as the file names it. */
export interface Entry {
  readonly date: PlainDate.PlainDate
  readonly summary: string
}

export type CalendarError = InvalidParameters | UpstreamError

const yearOf = (date: PlainDate.PlainDate) => PlainDate.toParts(date).year

/** The listed collections of one published year, checked to be that year's. */
const yearEntries = (request: Requester, key: Parameters<Requester["ics"]>[1], year: number) =>
  Effect.flatMap(request.ics("calendar", key, year), (events) => {
    // An empty calendar is what the site sends for an address or year it does not know: for a year the page
    // links, it is a fault on the site's side, never "no pickups".
    if (events.length === 0) {
      return Effect.fail(new UpstreamDecodeError({ operation: "calendar", issue: "the calendar file for a year the page links lists no events" }))
    }
    if (Arr.some(events, (event) => yearOf(event.date) !== year)) {
      return Effect.fail(new UpstreamDecodeError({ operation: "calendar", issue: "the calendar file lists days outside the year asked for" }))
    }
    if (Arr.some(events, (event) => event.summary === null || event.summary.trim() === "")) {
      return Effect.fail(new UpstreamDecodeError({ operation: "calendar", issue: "an event has no name" }))
    }
    return Effect.succeed(Arr.flatMap(events, (event): ReadonlyArray<Entry> =>
      event.cancelled || event.summary === null ? [] : [{ date: event.date, summary: event.summary.trim() }]))
  })

/**
 * The collections listed for the address between two dates (inclusive), each
 * day and name once, in date order. Days not published are absent.
 */
export const calendar = (request: Requester) =>
  Effect.fn("ICalendar.calendar")(function*(query: Collector.ScheduleQuery): Effect.fn.Return<ReadonlyArray<Entry>, CalendarError> {
    yield* Effect.annotateCurrentSpan({ from: query.from, to: query.to })
    if (query.from > query.to) {
      return yield* new InvalidParameters({ message: `The range starts (${query.from}) after it ends (${query.to})` })
    }
    const key = yield* keyFromId(query.addressId)
    const page = yield* request.page("calendar", key)
    if (!page.known) {
      return yield* new UpstreamDecodeError({ operation: "calendar", issue: "the result page no longer knows the address" })
    }
    const years = Arr.filter(page.years, (year) => year >= yearOf(query.from) && year <= yearOf(query.to))
    const listed = Arr.flatten(yield* Effect.forEach(years, (year) => yearEntries(request, key, year)))
    const inRange = Arr.filter(listed, (entry) => entry.date >= query.from && entry.date <= query.to)
    return Arr.sort(
      Arr.dedupeWith(inRange, (a, b) => a.date === b.date && a.summary.toLowerCase() === b.summary.toLowerCase()),
      Order.mapInput(PlainDate.Order, (entry: Entry) => entry.date)
    )
  })
