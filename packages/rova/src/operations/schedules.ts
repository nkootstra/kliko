/**
 * `GET /api/waste-calendar/year?postalcode=&houseNumber=&addition=&year=`:
 * the calendar, one year per request.
 *
 * Asking for the current year also returns next year's entries once they are
 * published, so years overlap; entries are merged per type and day. ROVA
 * publishes a year as a whole (the 2027 calendars went online on
 * 9 December 2026), and a year it has not published is an empty list, so the
 * SDK reports exactly the days ROVA lists and never extends a pattern.
 */
import { type Collector, InvalidParameters, type PickupSchedule, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Record from "effect/Record"
import { type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import * as RovaPickupType from "../schemas/PickupType.ts"
import { CalendarResponse, type CalendarEntry } from "../schemas/Wire.ts"
import { type Key, keyFromId, stillKnown } from "./findAddresses.ts"
import { decode, jsonOf, type Requester } from "./request.ts"

export type SchedulesError = InvalidParameters | UpstreamError

/**
 * Maps entries to types, keeps the range, merges duplicates and groups by
 * type, in a fixed order. Pure, so the rules are tested without HTTP.
 */
export const toSchedules = (
  list: ReadonlyArray<CalendarEntry>,
  range: { readonly from: PlainDate.PlainDate; readonly to: PlainDate.PlainDate }
): ReadonlyArray<PickupSchedule> => {
  const inRange = Arr.filter(list, (entry) => entry.date >= range.from && entry.date <= range.to)
  const pickups = Arr.map(inRange, (entry) => ({ type: RovaPickupType.fromWasteType(entry.wasteType), date: entry.date }))
  const byType = Arr.groupBy(pickups, (pickup) => PickupType.key(pickup.type))
  return Arr.sort(
    Arr.map(Record.values(byType), (group): PickupSchedule => ({
      type: Arr.headNonEmpty(group).type,
      dates: Arr.dedupe(Arr.sort(Arr.map(group, (pickup) => pickup.date), PlainDate.Order))
    })),
    RovaPickupType.ScheduleOrder
  )
}

/** The calendar years a range touches. */
export const yearsOf = (range: { readonly from: PlainDate.PlainDate; readonly to: PlainDate.PlainDate }): ReadonlyArray<number> => {
  const first = PlainDate.toParts(range.from).year
  return Arr.makeBy(PlainDate.toParts(range.to).year - first + 1, (i) => first + i)
}

const yearOf = (request: Requester, key: Key) => (year: number) =>
  request("calendar", "/api/waste-calendar/year", {
    postalcode: key.postCode,
    houseNumber: key.houseNumber,
    addition: key.addition,
    year: String(year)
  }).pipe(
    Effect.flatMap(jsonOf("calendar")),
    // The calendar endpoint has no "unknown address" answer; if one came, it is not a calendar.
    Effect.catchTag("UnknownAddress", () =>
      Effect.fail(new UpstreamDecodeError({ operation: "calendar", issue: "an unknown-address answer" }))),
    Effect.flatMap(decode(CalendarResponse, "calendar"))
  )

/**
 * The pickups for an address between two dates (inclusive), grouped by type.
 * Days ROVA has not published are simply absent; `knownUntil` in the core
 * says how far the calendar reaches.
 */
export const schedules = (request: Requester) =>
  Effect.fn("Rova.schedules")(function*(
    query: Collector.ScheduleQuery
  ): Effect.fn.Return<ReadonlyArray<PickupSchedule>, SchedulesError> {
    yield* Effect.annotateCurrentSpan({ from: query.from, to: query.to })
    if (query.from > query.to) {
      return yield* new InvalidParameters({ message: `The range starts (${query.from}) after it ends (${query.to})` })
    }
    const key = yield* keyFromId(query.addressId)
    const years = yield* Effect.forEach(yearsOf(query), yearOf(request, key), { concurrency: 2 })
    const entries = Arr.flatten(years)
    // ROVA answers an empty list for an address it no longer knows too: that is
    // not "no pickups", so check before saying so.
    if (!Arr.isReadonlyArrayNonEmpty(entries) && !(yield* stillKnown(request)(key))) {
      return yield* new UpstreamDecodeError({ operation: "calendar", issue: "ROVA no longer knows this address" })
    }
    const result = toSchedules(entries, query)
    const unknown = Arr.filter(result, (s) => PickupType.PickupType.guards.Unknown(s.type))
    if (Arr.isReadonlyArrayNonEmpty(unknown)) {
      yield* Effect.logDebug("rova entries with an unmapped type").pipe(
        Effect.annotateLogs({ types: Arr.map(unknown, (s) => PickupType.key(s.type)).join(", ") })
      )
    }
    return result
  })
