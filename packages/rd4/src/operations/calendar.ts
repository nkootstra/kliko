/**
 * The calendar, over `GET /waste-calendar`, one year per request.
 *
 * Rd4 publishes a calendar year as a whole (2027 was online in early December
 * 2026) and refuses a year it has not published with 422 "Er is geen
 * kalender gevonden voor dit jaartal". So the SDK asks for every year a range
 * touches, reports exactly the days Rd4 lists, and reads an unpublished year
 * as no days: `knownUntil` in the core then stops at the last published day.
 * It never extends a pattern, which matters here: GFT goes from every two
 * weeks to every four in December, January and February, and the dates show
 * it.
 *
 * A year the lookup has just read is not asked again (see `years.ts`).
 *
 * The SDK returns Rd4's entries (a day and a code); the collector maps codes
 * to types and adds its own put-out rules (see `Client.ts`).
 */
import { type Collector, InvalidParameters, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Order from "effect/Order"
import { type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import type { Entry } from "../schemas/Wire.ts"
import { type Key, keyFromId } from "./findAddresses.ts"
import { Answer } from "./request.ts"
import type { Years } from "./years.ts"

export type CalendarError = InvalidParameters | UpstreamError

/** The calendar years a range touches. */
export const yearsOf = (range: { readonly from: PlainDate.PlainDate; readonly to: PlainDate.PlainDate }): ReadonlyArray<number> => {
  const first = PlainDate.toParts(range.from).year
  return Arr.makeBy(PlainDate.toParts(range.to).year - first + 1, (i) => first + i)
}

/**
 * One year's entries; none when Rd4 has not published the year. A year before `thisYear` (asked
 * only for the Calendar's look-back, from January to early March) may not know a home built since:
 * none either. From the current year on, an address Rd4 no longer knows is an error.
 */
const yearOf = (years: Years, key: Key, thisYear: number) => (year: number): Effect.Effect<ReadonlyArray<Entry>, UpstreamError> =>
  Effect.flatMap(years.get(key, year), (answered) =>
    Answer.$match(answered, {
      Calendar: ({ calendar }) => Effect.succeed(Arr.flatten(calendar.data.items)),
      NoYear: () => Effect.succeed<ReadonlyArray<Entry>>([]),
      // Asked only about an address Rd4 knew: if it no longer does, its calendar can't be trusted, and it is not "no pickups".
      NoAddress: () =>
        year < thisYear
          ? Effect.succeed<ReadonlyArray<Entry>>([])
          : Effect.fail(new UpstreamDecodeError({ operation: "calendar", issue: "Rd4 no longer knows this address", reason: "addressGone" }))
    }))

/**
 * Rd4's entries for an address between two dates (inclusive), each day and
 * code once, in date order. Days Rd4 has not published are simply absent.
 */
export const calendar = (years: Years) =>
  Effect.fn("Rd4.calendar")(function*(query: Collector.ScheduleQuery): Effect.fn.Return<ReadonlyArray<Entry>, CalendarError> {
    yield* Effect.annotateCurrentSpan({ from: query.from, to: query.to })
    if (query.from > query.to) {
      return yield* new InvalidParameters({ message: `The range starts (${query.from}) after it ends (${query.to})` })
    }
    const key = yield* keyFromId(query.addressId)
    const thisYear = PlainDate.toParts(yield* PlainDate.today()).year
    const answered = yield* Effect.forEach(yearsOf(query), yearOf(years, key, thisYear), { concurrency: 2 })
    const inRange = Arr.filter(Arr.flatten(answered), (entry) => entry.date >= query.from && entry.date <= query.to)
    return Arr.sort(
      Arr.dedupeWith(inRange, (a, b) => a.date === b.date && a.type === b.type),
      Order.mapInput(PlainDate.Order, (entry: Entry) => entry.date)
    )
  })
