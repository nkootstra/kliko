/**
 * `GET /api/waste-calendar/year?postalcode=&houseNumber=&addition=&year=`:
 * the calendar, one year per request. And
 * `GET /api/my-rova/grip/location?postalCode=&housenumber=&addition=&token=`:
 * the days the GRIP-wagen (a drop-off truck) stops near the address, which
 * ROVA's own site adds to the calendar the same way.
 *
 * Asking for the current year also returns next year's entries once they are
 * published, so years overlap; entries are merged per type and day. ROVA
 * publishes a year as a whole (the 2027 calendars went online on
 * 9 December 2026), and a year it has not published is an empty list, so the
 * SDK reports exactly the days ROVA lists and never extends a pattern.
 */
import { type Collector, InvalidParameters, type PickupSchedule, PickupType, PlainDate, Upstream } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Record from "effect/Record"
import { type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import * as RovaPickupType from "../schemas/PickupType.ts"
import { CalendarResponse, type CalendarEntry, GripLocation } from "../schemas/Wire.ts"
import { type Key, keyFromId, stillKnown } from "./findAddresses.ts"
import { Answer, GRIP_UNKNOWN, jsonOf, type Requester } from "./request.ts"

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
    // The calendar endpoint has no "unknown address" answer (it is asked with none), so this cannot happen.
    Effect.catchTag("UnknownAddress", () =>
      Effect.fail(new UpstreamDecodeError({ operation: "calendar", issue: "an unknown-address answer" }))),
    Effect.flatMap(Upstream.decodeWith("calendar", CalendarResponse))
  )

/** The GRIP-wagen as ROVA's own site names it in the calendar: a drop-off, never a bin (see `PickupType.ts`). */
const GRIP_WAGEN = { code: "grip", title: "GRIP-wagen" }

/**
 * The days the GRIP-wagen stops near the address, as calendar entries: only
 * the days ROVA lists, never a day worked out from its schedule text. None
 * when the municipality has no GRIP-wagen (204). The token is the app's push
 * token, which Kliko does not have: ROVA's site sends it empty too.
 */
export const gripOf: (request: Requester, key: Key) => Effect.Effect<ReadonlyArray<CalendarEntry>, UpstreamError> = Effect.fn(
  "Rova.gripOf"
)(function*(request: Requester, key: Key): Effect.fn.Return<ReadonlyArray<CalendarEntry>, UpstreamError> {
  return yield* request("grip", "/api/my-rova/grip/location", {
    postalCode: key.postCode,
    housenumber: key.houseNumber,
    addition: key.addition,
    token: ""
  }, GRIP_UNKNOWN).pipe(
    Effect.flatMap((answered) =>
      Answer.$is("NoContent")(answered)
        ? Effect.succeed<ReadonlyArray<CalendarEntry>>([])
        : jsonOf("grip")(answered).pipe(
          // Asked only about an address ROVA's lookup found: GRIP refusing it leaves the calendar incomplete, so it can't
          // be shown. Said as seen: in every refusal checked live, the address endpoint still knew the home (VERIFICATION.md).
          Effect.catchTag("UnknownAddress", () =>
            Effect.fail(new UpstreamDecodeError({ operation: "grip", issue: "GRIP refuses an address ROVA's lookup found", reason: "addressGone" }))),
          Effect.flatMap(Upstream.decodeWith("grip", GripLocation)),
          Effect.map((grip) =>
            Arr.map(
              Arr.dedupe([...grip.fullSchedule, ...(grip.nextDate === null ? [] : [grip.nextDate.date])]),
              (date): CalendarEntry => ({ date, wasteType: GRIP_WAGEN })
            )
          )
        )
    )
  )
})

/**
 * The pickups for an address between two dates (inclusive), grouped by type,
 * with the GRIP-wagen's days as a mobile drop-off.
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
    // The Calendar's window touches at most three years (from January to early March: last year's look-back, this
    // year and next), so they are asked together, beside the GRIP-wagen: one wave, never two.
    const [years, grip] = yield* Effect.all([
      Effect.forEach(yearsOf(query), yearOf(request, key), { concurrency: 3 }),
      gripOf(request, key)
    ], { concurrency: 2 })
    const entries = Arr.flatten(years)
    // ROVA answers an empty list for an address it no longer knows too: that is
    // not "no pickups", so check before saying so.
    if (!Arr.isReadonlyArrayNonEmpty(entries) && !(yield* stillKnown(request)(key))) {
      return yield* new UpstreamDecodeError({ operation: "calendar", issue: "ROVA no longer knows this address", reason: "addressGone" })
    }
    const result = toSchedules([...entries, ...grip], query)
    const unknown = Arr.filter(result, (s) => PickupType.PickupType.guards.Unknown(s.type))
    if (Arr.isReadonlyArrayNonEmpty(unknown)) {
      yield* Effect.logDebug("rova entries with an unmapped type").pipe(
        Effect.annotateLogs({ types: Arr.map(unknown, (s) => PickupType.key(s.type)).join(", ") })
      )
    }
    return result
  })
