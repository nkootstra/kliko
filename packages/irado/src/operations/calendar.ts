/**
 * The calendar, over the same pickups endpoint: one request answers every
 * day Irado has published for the address, from today to the end of the last
 * published year (2027 was online, complete, in December 2026).
 *
 * The SDK reports exactly the days Irado lists inside the range and never
 * extends a pattern: `knownUntil` in the core stops at the last published
 * day. Irado lists no day before today, so a range in the past has none.
 *
 * The answer the lookup has just read is not asked for again (see
 * `answers.ts`).
 *
 * The SDK returns Irado's entries (a day and a stream name); the collector
 * maps names to types and adds its own put-out rules (see `Client.ts`).
 */
import { type Collector, InvalidParameters, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Order from "effect/Order"
import { type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import type { Entry } from "../schemas/Wire.ts"
import { keyFromId } from "./findAddresses.ts"
import type { Answers } from "./answers.ts"
import { Answer } from "./request.ts"

export type CalendarError = InvalidParameters | UpstreamError

/**
 * Irado's entries for an address between two dates (inclusive), each day and
 * stream once, in date order. Days Irado has not published are simply absent.
 */
export const calendar = (answers: Answers) =>
  Effect.fn("Irado.calendar")(function*(query: Collector.ScheduleQuery): Effect.fn.Return<ReadonlyArray<Entry>, CalendarError> {
    yield* Effect.annotateCurrentSpan({ from: query.from, to: query.to })
    if (query.from > query.to) {
      return yield* new InvalidParameters({ message: `The range starts (${query.from}) after it ends (${query.to})` })
    }
    const key = yield* keyFromId(query.addressId)
    const answered = yield* answers.get(key)
    const entries = yield* Answer.$match(answered, {
      Known: ({ entries }) => Effect.succeed(entries),
      // Asked only about an address Irado knew: if it no longer does, its calendar can't be trusted, and it is not "no pickups".
      Unknown: () => Effect.fail(new UpstreamDecodeError({ operation: "calendar", issue: "Irado no longer knows this address", reason: "addressGone" }))
    })
    const inRange = Arr.filter(entries, (entry) => entry.date >= query.from && entry.date <= query.to)
    return Arr.sort(
      Arr.dedupeWith(inRange, (a, b) => a.date === b.date && a.type === b.type),
      Order.mapInput(PlainDate.Order, (entry: Entry) => entry.date)
    )
  })
