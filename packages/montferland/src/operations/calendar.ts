/**
 * The calendar, over the same endpoint: one request answers every coming
 * collection the API lists for the address (see `VERIFICATION.md` for how far
 * ahead it reaches).
 *
 * The SDK reports exactly the days the API lists inside the range and never
 * extends a pattern: `knownUntil` in the core stops at the last listed day.
 * The API lists no past day, so a range in the past has none.
 *
 * An answer with no day from today on is `NotPublished`, never "no pickups":
 * the API lists no past days, so after its last listed day every home would
 * otherwise read as having no kerbside pickups until the next year is listed.
 *
 * The SDK returns the API's entries (a day and a fraction number); the
 * collector maps fractions to types (see `Client.ts`).
 */
import { type Collector, InvalidParameters, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Order from "effect/Order"
import { type MontferlandError, NotPublished, UpstreamDecodeError } from "../errors.ts"
import type { Entry } from "../schemas/Wire.ts"
import { isSame, keyOf, unitFromId } from "./findAddresses.ts"
import { Answer, type Requester } from "./request.ts"

export type CalendarError = InvalidParameters | NotPublished | MontferlandError

const ByDate: Order.Order<Entry> = Order.combine(
  Order.mapInput(PlainDate.Order, (entry: Entry) => entry.date),
  Order.mapInput(Order.Number, (entry: Entry) => entry.fraction)
)

/**
 * The API's entries for an address between two dates (inclusive), each day
 * and fraction once, in date order. Days it does not list are absent.
 */
export const calendar = (request: Requester) =>
  Effect.fn("Montferland.calendar")(function*(query: Collector.ScheduleQuery): Effect.fn.Return<ReadonlyArray<Entry>, CalendarError> {
    yield* Effect.annotateCurrentSpan({ from: query.from, to: query.to })
    if (query.from > query.to) {
      return yield* new InvalidParameters({ message: `The range starts (${query.from}) after it ends (${query.to})` })
    }
    const key = keyOf(yield* unitFromId(query.addressId))
    const answered = yield* request("calendar", key)
    const entries = yield* Answer.$match(answered, {
      // Asked only about an address the API knew: if it no longer does, or answers for another unit, that is not "no pickups".
      Known: ({ address, entries }) =>
        isSame(key, address)
          ? Effect.succeed(entries)
          : Effect.fail(new UpstreamDecodeError({ operation: "calendar", issue: "the API answered for another address" })),
      Unknown: () => Effect.fail(new UpstreamDecodeError({ operation: "calendar", issue: "the API no longer knows this address" }))
    })
    const today = yield* PlainDate.today()
    if (!Arr.some(entries, (entry) => entry.date >= today)) return yield* new NotPublished({ operation: "calendar" })
    const inRange = Arr.filter(entries, (entry) => entry.date >= query.from && entry.date <= query.to)
    return Arr.sort(Arr.dedupeWith(inRange, (a, b) => a.date === b.date && a.fraction === b.fraction), ByDate)
  })
