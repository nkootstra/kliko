/**
 * The calendar, over the same route: one request answers every day Kliko
 * Groep has published for the address, the whole current year and the next
 * (in December 2026 every sampled home listed all of 2026 and 2027, through
 * 28 to 31 December 2027).
 *
 * The SDK reports exactly the days the portal lists inside the range and
 * never extends a pattern: `knownUntil` in the core stops at the last
 * published day. Days are shown only through 31 December of the last year
 * with December days, so a year listed only in part at its start is never
 * shown as a year with fewer pickups.
 *
 * An answer that lists no day at all is `NoDays`, and one with no day from
 * today on is `NotPublished`: neither is ever "no pickups" (see `errors.ts`).
 *
 * The answer the lookup has just read is not asked for again (see
 * `answers.ts`). The SDK returns the portal's entries (a day and a stream
 * code); the collector maps codes to types and adds the municipality's
 * put-out rules (see `Client.ts`).
 */
import { type Collector, InvalidParameters, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import { NoDays, NotPublished, type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import type { Portal } from "../Registry.ts"
import type { Entry } from "../schemas/Wire.ts"
import type { Answers } from "./answers.ts"
import { keyFromId } from "./findAddresses.ts"
import { Answer } from "./request.ts"

export type CalendarError = InvalidParameters | NoDays | NotPublished | UpstreamError

/** The last day worth showing: 31 December of the last year with December days, if any. */
export const publishedThrough = (dates: ReadonlyArray<PlainDate.PlainDate>): Option.Option<PlainDate.PlainDate> =>
  Option.flatMap(
    Arr.last(Arr.sort(Arr.filter(dates, (d) => PlainDate.toParts(d).month === 12), PlainDate.Order)),
    (d) => PlainDate.fromParts({ year: PlainDate.toParts(d).year, month: 12, day: 31 })
  )

const byDateThenCode: Order.Order<Entry> = Order.combine(
  Order.mapInput(PlainDate.Order, (entry: Entry) => entry.date),
  Order.mapInput(Order.String, (entry: Entry) => entry.code)
)

/**
 * The portal's entries for an address between two dates (inclusive), each
 * day and stream once, in date order. Days it has not published are absent.
 */
export const calendar = (portal: Portal, answers: Answers) =>
  Effect.fn("KlikoGroep.calendar")(function*(query: Collector.ScheduleQuery): Effect.fn.Return<ReadonlyArray<Entry>, CalendarError> {
    yield* Effect.annotateCurrentSpan({ from: query.from, to: query.to })
    if (query.from > query.to) {
      return yield* new InvalidParameters({ message: `The range starts (${query.from}) after it ends (${query.to})` })
    }
    const key = yield* keyFromId(query.addressId)
    const answered = yield* answers.get(portal.clientId, key)
    const entries = yield* Answer.$match(answered, {
      Known: ({ entries }) => Effect.succeed(entries),
      // Asked only about an address the portal knew: if it no longer does, it is not "no pickups".
      Unknown: () =>
        Effect.fail(new UpstreamDecodeError({ operation: "calendar", issue: "Kliko Groep no longer knows this address", reason: "addressGone" }))
    })
    if (!Arr.isReadonlyArrayNonEmpty(entries)) return yield* new NoDays({ operation: "calendar" })
    const today = yield* PlainDate.today()
    if (!Arr.some(entries, (entry) => entry.date >= today)) return yield* new NotPublished({ operation: "calendar" })
    const to = Option.match(publishedThrough(Arr.map(entries, (e) => e.date)), {
      onNone: () => query.to,
      onSome: (end) => (end < query.to ? end : query.to)
    })
    const inRange = Arr.filter(entries, (entry) => entry.date >= query.from && entry.date <= to)
    return Arr.sort(Arr.dedupeWith(inRange, (a, b) => a.date === b.date && a.code === b.code), byDateThenCode)
  })
