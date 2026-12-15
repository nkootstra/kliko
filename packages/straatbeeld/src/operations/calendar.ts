/**
 * The calendar, over the same endpoint: one request answers every day
 * Straatbeeld has published for the address's postcode, from today through
 * the end of the year whose calendar the municipality has activated (in
 * December 2026 Drimmelen's 2027 was not, so the answer ran to 30 December
 * 2026).
 *
 * The SDK reports exactly the days Straatbeeld lists inside the range and
 * never extends a pattern: `knownUntil` in the core stops at the last
 * published day. Straatbeeld lists no day before today, so a range in the
 * past has none.
 *
 * The SDK returns Straatbeeld's entries (a day and a stream name); the
 * collector maps names to types and adds its own put-out rules (see
 * `Client.ts`).
 */
import { type Collector, InvalidParameters, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Order from "effect/Order"
import { type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import type { Entry } from "../schemas/Wire.ts"
import { keyFromId } from "./findAddresses.ts"
import { Answer, type Requester } from "./request.ts"

export type CalendarError = InvalidParameters | UpstreamError

/**
 * Straatbeeld's entries for an address between two dates (inclusive), each
 * day and stream once, in date order. Days it has not published are absent.
 */
export const calendar = (request: Requester) =>
  Effect.fn("Straatbeeld.calendar")(function*(query: Collector.ScheduleQuery): Effect.fn.Return<ReadonlyArray<Entry>, CalendarError> {
    yield* Effect.annotateCurrentSpan({ from: query.from, to: query.to })
    if (query.from > query.to) {
      return yield* new InvalidParameters({ message: `The range starts (${query.from}) after it ends (${query.to})` })
    }
    const key = yield* keyFromId(query.addressId)
    const answered = yield* request("calendar", { postCode: key.postCode, houseNumber: key.houseNumber })
    const entries = yield* Answer.$match(answered, {
      Known: ({ entries }) => Effect.succeed(entries),
      // Asked only about an address Straatbeeld had a calendar for: if it no longer does, it is not "no pickups".
      Unknown: () => Effect.fail(new UpstreamDecodeError({ operation: "calendar", issue: "Straatbeeld no longer has a calendar for this postcode" }))
    })
    const inRange = Arr.filter(entries, (entry) => entry.date >= query.from && entry.date <= query.to)
    return Arr.sort(
      Arr.dedupeWith(inRange, (a, b) => a.date === b.date && a.name === b.name),
      Order.mapInput(PlainDate.Order, (entry: Entry) => entry.date)
    )
  })
