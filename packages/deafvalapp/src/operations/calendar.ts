/**
 * The calendar, over `service=OPHAALSCHEMA`: one request per address.
 *
 * The data service answers with the current calendar year, past days
 * included, and the next year once the municipality has published it (Land
 * van Cuijk's 2027 dates were online in early December 2026; Maashorst's were
 * not). The SDK reports exactly the days it lists and never extends a
 * pattern, which matters here: Helmond collects residual waste every four
 * weeks instead of two in its 2027 pilot areas, and Land van Cuijk collects
 * GFT+E less often in winter. The dates show both. `knownUntil` in the core
 * stops at the last listed day.
 *
 * A year's answer also runs a little into the next one, unevenly (December
 * 2026: Helmond lists every stream through January 2028, Land van Cuijk and
 * Boekel only GFT+E and PMD in its first week). A partial month would make
 * the core's "known until" claim days for streams that have none listed yet,
 * so the SDK shows days only through 31 December of the last year with
 * December days: the last year the municipality has published to its end.
 * An answer without any December day is shown as listed.
 *
 * A unit's answer the lookup has just read is not asked for again (see
 * `answers.ts`).
 *
 * The SDK returns DeAfvalApp's entries (a day and a code); the collector maps
 * codes to types and adds its own put-out rules (see `Client.ts`).
 */
import { type Collector, InvalidParameters, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import type { UpstreamError } from "../errors.ts"
import type { Entry } from "../schemas/Wire.ts"
import type { Answers } from "./answers.ts"
import { keyFromId } from "./findAddresses.ts"

export type CalendarError = InvalidParameters | UpstreamError

/** The last day worth showing: 31 December of the last year with December days, if any. */
export const publishedThrough = (listed: ReadonlyArray<Entry>): Option.Option<PlainDate.PlainDate> =>
  Option.map(
    Arr.last(Arr.sort(Arr.filter(Arr.map(listed, (e) => e.date), (d) => PlainDate.toParts(d).month === 12), PlainDate.Order)),
    (d) => PlainDate.lastOfYear(PlainDate.toParts(d).year)
  )

/**
 * DeAfvalApp's entries for an address between two dates (inclusive), each
 * day and code once, in date order. Days it has not published are absent.
 */
export const calendar = (answers: Answers) =>
  Effect.fn("DeAfvalApp.calendar")(function*(query: Collector.ScheduleQuery): Effect.fn.Return<ReadonlyArray<Entry>, CalendarError> {
    yield* Effect.annotateCurrentSpan({ from: query.from, to: query.to })
    if (query.from > query.to) {
      return yield* new InvalidParameters({ message: `The range starts (${query.from}) after it ends (${query.to})` })
    }
    const key = yield* keyFromId(query.addressId)
    const listed = yield* answers.get(key)
    const to = Option.match(publishedThrough(listed), { onNone: () => query.to, onSome: (end) => end < query.to ? end : query.to })
    const inRange = Arr.filter(listed, (entry) => entry.date >= query.from && entry.date <= to)
    return Arr.sort(
      Arr.dedupeWith(inRange, (a, b) => a.date === b.date && a.code === b.code),
      Order.mapInput(PlainDate.Order, (entry: Entry) => entry.date)
    )
  })
