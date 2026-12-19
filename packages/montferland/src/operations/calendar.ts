/**
 * The calendar: the afvalwijzer's printable calendar, one PDF per year (see
 * `schemas/Pdf.ts`), in a session signed in with the address.
 *
 * The calendar page names the address and offers a tab per published year
 * (2025, 2026 and 2027 in December 2026). For each year the range touches
 * that has a tab, the tab is selected and that year's PDF read; its title
 * must name that year and its header the unit asked for. A year without a
 * tab, or whose PDF lists no day, is not published: nothing is guessed for it
 * and the core's `knownUntil` stops at the last day listed. A known address
 * with no day in any year asked for is `NotPublished`, never "no pickups".
 *
 * The SDK returns the printed days (a day and a stream's name); the
 * collector maps names to types (see `Client.ts`).
 */
import { type Collector, InvalidParameters, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import { type MontferlandError, NotPublished, UpstreamDecodeError } from "../errors.ts"
import { matches, yearTabs } from "../schemas/Page.ts"
import { type Day, read } from "../schemas/Pdf.ts"
import { named, unitFromId } from "./findAddresses.ts"
import type { Sessions } from "./session.ts"

export type CalendarError = InvalidParameters | NotPublished | MontferlandError

const ByDate: Order.Order<Day> = Order.combine(
  Order.mapInput(PlainDate.Order, (day: Day) => day.date),
  Order.mapInput(Order.String, (day: Day) => day.name)
)

const decode = (issue: string) => Effect.fail(new UpstreamDecodeError({ operation: "calendar", issue }))

/**
 * The printed days for an address between two dates (inclusive), each day
 * and name once, in date order. Days the calendar does not list are absent.
 */
export const calendar = (sessions: Sessions) =>
  Effect.fn("Montferland.calendar")(function*(query: Collector.ScheduleQuery): Effect.fn.Return<ReadonlyArray<Day>, CalendarError> {
    yield* Effect.annotateCurrentSpan({ from: query.from, to: query.to })
    if (query.from > query.to) {
      return yield* new InvalidParameters({ message: `The range starts (${query.from}) after it ends (${query.to})` })
    }
    const unit = yield* unitFromId(query.addressId)
    const session = yield* sessions
    // Asked only about an address the site knew: if it no longer does, or names another unit, that is not "no pickups".
    if ((yield* session.signIn(yield* session.form, unit)) === "Unknown") return yield* Effect.fail(new UpstreamDecodeError({ operation: "calendar", issue: "the site no longer knows this address", reason: "addressGone" }))
    const first = yield* session.calendarPage
    if (Option.isNone(yield* named("calendar", first, unit))) return yield* decode("the site names another address")
    const tabs = yield* Option.match(yearTabs(first), { onNone: () => decode("the calendar page has no year tabs"), onSome: Effect.succeed })
    const from = PlainDate.toParts(query.from).year
    const wanted = Arr.filter(tabs, (tab) => tab.year >= from && tab.year <= PlainDate.toParts(query.to).year)
    const years = yield* Effect.forEach(wanted, (tab, i) =>
      Effect.gen(function*() {
        // The page's form state changes with each postback: take it fresh for every tab after the first.
        const page = i === 0 ? first : yield* session.calendarPage
        yield* session.selectYear(page, tab.target)
        const printed = yield* read(yield* session.printable)
        if (printed.year !== tab.year) return yield* decode("the printable calendar is for another year")
        if (Option.isNone(matches(printed.address, unit))) return yield* decode("the printable calendar names another address")
        return printed.days
      }))
    const days = Arr.flatten(years)
    if (!Arr.isReadonlyArrayNonEmpty(days)) return yield* new NotPublished({ operation: "calendar" })
    const inRange = Arr.filter(days, (day) => day.date >= query.from && day.date <= query.to)
    return Arr.sort(Arr.dedupeWith(inRange, (a, b) => a.date === b.date && a.name === b.name), ByDate)
  })
