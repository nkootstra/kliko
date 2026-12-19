/**
 * `GET /afvalkalender.json?from=&till=`: the calendar of the address in the
 * session, any range in one request.
 *
 * Circulus publishes a year as a whole, as a calendar file for residents to
 * import (`/afvalkalender.ics?year=`). Its JSON runs ahead of that: in
 * December 2026 it listed days in January 2028 for every home, and paper
 * collections through 2029 for some, while the 2028 file was still empty. So
 * a day after the current year is shown only once that year's file holds any
 * day for the address. The SDK asks for each later year the range touches.
 *
 * Each call opens its own session, puts the address in it and confirms it
 * (see `findAddresses.ts`) before reading the calendar, so the days are always
 * those of the address asked for. The SDK reports only days Circulus lists and
 * never extends a pattern. `knownUntil` in the core says how far the calendar
 * reaches.
 */
import { type Collector, InvalidParameters, type PickupSchedule, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import { type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import * as CirculusPickupType from "../schemas/PickupType.ts"
import type { Stream } from "../schemas/Wire.ts"
import { enter, keyFromId } from "./findAddresses.ts"
import type { Sessions } from "./session.ts"

export type SchedulesError = InvalidParameters | UpstreamError

/**
 * Maps streams to types, keeps the range, merges duplicate days and groups by
 * type, in a fixed order. Pure, so the rules are tested without HTTP.
 */
export const toSchedules = (
  streams: ReadonlyArray<Stream>,
  range: { readonly from: PlainDate.PlainDate; readonly to: PlainDate.PlainDate },
  /** Whether a day's year may be shown (see above). */
  shown: (year: number) => boolean
): ReadonlyArray<PickupSchedule> => {
  const pickups = Arr.flatMap(streams, (stream) =>
    Arr.map(
      Arr.filter(stream.dates, (date) => date >= range.from && date <= range.to && shown(Number(date.slice(0, 4)))),
      (date) => ({ type: CirculusPickupType.fromCode(stream.code), date })
    ))
  const byType = Arr.groupBy(pickups, (pickup) => PickupType.key(pickup.type))
  return Arr.sort(
    Arr.map(Record.values(byType), (group): PickupSchedule => ({
      type: Arr.headNonEmpty(group).type,
      dates: Arr.dedupe(Arr.sort(Arr.map(group, (pickup) => pickup.date), PlainDate.Order))
    })),
    CirculusPickupType.ScheduleOrder
  )
}

/**
 * The pickups for an address between two dates (inclusive), grouped by type.
 * Days Circulus has not published are simply absent.
 */
export const schedules = (sessions: Sessions) =>
  Effect.fn("Circulus.schedules")(function*(
    query: Collector.ScheduleQuery
  ): Effect.fn.Return<ReadonlyArray<PickupSchedule>, SchedulesError> {
    yield* Effect.annotateCurrentSpan({ from: query.from, to: query.to })
    if (query.from > query.to) {
      return yield* new InvalidParameters({ message: `The range starts (${query.from}) after it ends (${query.to})` })
    }
    const key = yield* keyFromId(query.addressId)
    const session = yield* sessions
    // Found before, so a home Circulus no longer knows is not "no pickups": the calendar can't be read.
    if (Option.isNone(yield* enter(session, key))) {
      return yield* new UpstreamDecodeError({ operation: "calendar", issue: "Circulus no longer knows this address", reason: "addressGone" })
    }
    // Every later year the range touches, asked in the same session: published or not.
    const thisYear = Number((yield* PlainDate.today()).slice(0, 4))
    const later = Arr.range(Math.max(thisYear + 1, Number(query.from.slice(0, 4))), Number(query.to.slice(0, 4)))
    // The calendar and the year checks only read the address the session holds, so they are asked
    // at once, at most three in flight (the calendar and two years). Results match asking them one
    // after another (proven live, see the README, "What the live site does"); any failure fails the whole answer.
    const { calendar, checked } = yield* Effect.all({
      calendar: session.calendar(query.from, query.to),
      checked: Effect.forEach(
        Arr.filter(later, (y) => y > thisYear),
        (year) => Effect.map(session.published(year), (yes) => ({ year, yes })),
        { concurrency: 2 }
      )
    }, { concurrency: 2 })
    const published = Arr.filter(checked, (p) => p.yes)
    const shown = (year: number) => year <= thisYear || Arr.some(published, (p) => p.year === year)
    // No `garbage` at all: a home with only shared (underground) containers. The session was
    // confirmed above, so this is an answer, not a lost session.
    const result = toSchedules(calendar.customData.response.garbage ?? [], query, shown)
    const unknown = Arr.filter(result, (s) => PickupType.PickupType.guards.Unknown(s.type))
    if (Arr.isReadonlyArrayNonEmpty(unknown)) {
      yield* Effect.logDebug("circulus streams with an unmapped code").pipe(
        Effect.annotateLogs({ types: Arr.map(unknown, (s) => PickupType.key(s.type)).join(", ") })
      )
    }
    return result
  })
