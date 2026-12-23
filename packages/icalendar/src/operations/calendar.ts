/**
 * The calendar: the result page, then one calendar file per year the range
 * touches and the page links.
 *
 * Publication comes from the page alone. A year it does not link is not
 * published, and is never asked for: the file for it would be an empty
 * calendar, indistinguishable from a home without pickups. A year it links
 * is read whole, and every event in it must fall in that year: a file that
 * holds another year's days (a site answering the current year whatever year
 * is asked, as Edam-Volendam's does) is an error, never a calendar. A source
 * may accept such a day only when that year's own linked file lists the same
 * day and stream, or the page says a collection moved there (`outOfYear`; Goes). An empty file for
 * a linked year is an error, unless the page lists no next collections
 * either (`datesList`). Cancelled events are dropped; a day listed
 * twice under one name counts once.
 *
 * The SDK reports exactly the days the files list and never extends a
 * pattern. `knownUntil` in the core stops at the last listed day.
 */
import { type Collector, InvalidParameters, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Order from "effect/Order"
import * as Record from "effect/Record"
import { type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import type * as Ics from "../Ics.ts"
import type { Sitebox } from "../Registry.ts"
import * as Page from "../schemas/Page.ts"
import { keyFromId } from "./findAddresses.ts"
import type { Requester } from "./request.ts"

/** One collection as the file names it. */
export interface Entry {
  readonly date: PlainDate.PlainDate
  readonly summary: string
}

export type CalendarError = InvalidParameters | UpstreamError

/**
 * What the files list for the address in the range, and whether the source publishes no day at all for it where
 * Kliko may not read that as "no kerbside pickups" (`Sitebox.noDaysPublished`): a unit with both a letter and an
 * addition, a page without its list of next collections, and every linked file in the range empty.
 */
export interface Listing {
  readonly entries: ReadonlyArray<Entry>
  readonly noDaysPublished: boolean
}

const yearOf = (date: PlainDate.PlainDate) => PlainDate.toParts(date).year

const decodeError = (issue: string) => new UpstreamDecodeError({ operation: "calendar", issue })

const sameCollection = (a: Ics.Event, b: Ics.Event) =>
  a.date === b.date && a.cancelled === b.cancelled && (a.summary ?? "").trim().toLowerCase() === (b.summary ?? "").trim().toLowerCase()

/**
 * The listed collections of one published year, checked. An empty file is an error unless the page says the
 * home has no kerbside collection (`noKerbside`). An event dated in another year is an error, unless the source
 * accepts it when confirmed (`Sitebox.outOfYear`): the page says a collection of this year moved there (1 January's,
 * to 30 December), and then it is listed; or that year's own file, linked by the page, lists the same day and stream,
 * and then it is dropped here (its own year's file carries it). One that is past, in the week beside this year, is
 * dropped too: the page no longer lists it, so nothing can confirm it, and it is no longer to be put out.
 */
const yearEntries = (
  source: Sitebox,
  noKerbside: boolean,
  files: { readonly [year: string]: ReadonlyArray<Ics.Event> },
  moved: ReadonlyArray<Page.Moved>,
  today: PlainDate.PlainDate,
  year: number
): Effect.Effect<ReadonlyArray<Entry>, UpstreamDecodeError> => {
  const events = files[String(year)] ?? []
  // An empty calendar is what the site sends for an address or year it does not know: for a year the page
  // links, it is a fault on the site's side, never "no pickups", unless the page itself says so.
  if (events.length === 0) {
    return noKerbside ? Effect.succeed([]) : Effect.fail(decodeError("the calendar file for a year the page links lists no events"))
  }
  if (Arr.some(events, (event) => event.summary === null || event.summary.trim() === "")) {
    return Effect.fail(decodeError("an event has no name"))
  }
  const outside = Arr.filter(events, (event) => yearOf(event.date) !== year)
  const beside = (date: PlainDate.PlainDate) => yearOf(PlainDate.addDays(date, 7)) === year || yearOf(PlainDate.addDays(date, -7)) === year
  const moves = source.outOfYear === "refused" ? [] : Page.movedFrom(moved, year)
  const streamOf = (event: Ics.Event) => (event.summary ?? "").trim().toLowerCase()
  const movedHere = (event: Ics.Event) => Arr.some(moves, (move) => move.date === event.date && move.stream === streamOf(event))
  // The page moves this collection into another year, the file still has it on its old day: they contradict.
  const movedAway = (event: Ics.Event) =>
    Arr.some(moves, (move) => yearOf(move.date) !== year && move.old === event.date && move.stream === streamOf(event))
  if (Arr.some(events, (event) => !event.cancelled && movedAway(event))) {
    return Effect.fail(decodeError("the calendar file lists a day the page says moved to another year"))
  }
  const confirmed = (event: Ics.Event) =>
    movedHere(event) ||
    Arr.some(files[String(yearOf(event.date))] ?? [], (other) => sameCollection(event, other)) ||
    (event.date < today && beside(event.date))
  if (outside.length > 0 && (source.outOfYear === "refused" || !Arr.every(outside, confirmed))) {
    return Effect.fail(decodeError("the calendar file lists days outside the year asked for"))
  }
  return Effect.succeed(Arr.flatMap(events, (event): ReadonlyArray<Entry> =>
    event.cancelled || event.summary === null || (yearOf(event.date) !== year && !movedHere(event)) ? [] : [{ date: event.date, summary: event.summary.trim() }]))
}

/**
 * The collections listed for the address between two dates (inclusive), each
 * day and name once, in date order. Days not published are absent.
 */
export const calendar = (source: Sitebox, request: Requester) =>
  Effect.fn("ICalendar.calendar")(function*(query: Collector.ScheduleQuery): Effect.fn.Return<Listing, CalendarError> {
    yield* Effect.annotateCurrentSpan({ from: query.from, to: query.to })
    if (query.from > query.to) {
      return yield* new InvalidParameters({ message: `The range starts (${query.from}) after it ends (${query.to})` })
    }
    const key = yield* keyFromId(query.addressId)
    const page = yield* request.page("calendar", key)
    if (!page.known) {
      return yield* new UpstreamDecodeError({ operation: "calendar", issue: "the result page no longer knows the address", reason: "addressGone" })
    }
    // A collection moved across New Year is in the file of the year it moved from: read that year too when the page
    // says one moved into the range.
    const movedInto = (year: number) =>
      source.outOfYear !== "refused" && Arr.some(Page.movedFrom(page.moved, year), ({ date }) => date >= query.from && date <= query.to)
    const years = Arr.filter(page.years, (year) => (year >= yearOf(query.from) && year <= yearOf(query.to)) || movedInto(year))
    const read = (wanted: ReadonlyArray<number>) =>
      Effect.forEach(wanted, (year) => Effect.map(request.ics("calendar", key, year), (events) => ({ year, events })))
    const first = yield* read(years)
    const noDaysPublished = source.noDaysPublished !== undefined && key.houseLetter !== "" && key.addition !== "" &&
      page.noKerbside && Arr.isReadonlyArrayNonEmpty(first) && Arr.every(first, ({ events }) => events.length === 0)
    if (noDaysPublished) return { entries: [], noDaysPublished }
    // A source that accepts confirmed out-of-year events also reads the neighbouring year's file, when the page links it.
    const neighbours = source.outOfYear === "refused" ? [] : Arr.dedupe(Arr.filter(
      Arr.flatMap(first, ({ events, year }) => Arr.map(Arr.filter(events, (event) => yearOf(event.date) !== year), (event) => yearOf(event.date))),
      (year) => Arr.contains(page.years, year) && !Arr.contains(years, year)
    ))
    const today = yield* PlainDate.today()
    const files = Record.fromEntries(Arr.map([...first, ...(yield* read(neighbours))], ({ events, year }) => [String(year), events]))
    const listed = Arr.flatten(yield* Effect.forEach(years, (year) => yearEntries(source, page.noKerbside, files, page.moved, today, year)))
    const inRange = Arr.filter(listed, (entry) => entry.date >= query.from && entry.date <= query.to)
    const entries = Arr.sort(
      Arr.dedupeWith(inRange, (a, b) => a.date === b.date && a.summary.toLowerCase() === b.summary.toLowerCase()),
      Order.mapInput(PlainDate.Order, (entry: Entry) => entry.date)
    )
    return { entries, noDaysPublished: false }
  })
