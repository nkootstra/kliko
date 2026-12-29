/**
 * The calendar: the days in the calendar page's Livewire snapshot (see
 * `schemas/Wire.ts` and `calendar.ts`).
 *
 * Afvalhulp publishes whole years: in December 2026 every address with
 * kerbside collections had days from January 2026 through December 2027.
 * The SDK reports exactly the days the snapshot lists and never extends a
 * pattern: the publication boundary is the last listed day, where
 * `knownUntil` in the core stops. (The calendar file the page links runs a
 * few days into the next year; the snapshot, which the page shows, does not.) An address the snapshot lists no day for at all has no
 * kerbside collections (Afvalhulp shows "(geen ophaaldagen)" for every month).
 *
 * The days come from a page whose heading named exactly the address asked
 * for: the one the lookup read in the last 30 seconds (see `answers.ts`), or,
 * when there is none, one read now in a new session that puts the address in
 * it and confirms it (see `findAddresses.ts`).
 */
import { type Collector, InvalidParameters, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Order from "effect/Order"
import type { UpstreamError } from "../errors.ts"
import type { Answers } from "./answers.ts"
import type { Entry } from "./calendar.ts"
import { keyFromId } from "./findAddresses.ts"

export { type Entry, entriesOf, readSnapshot } from "./calendar.ts"

export type SchedulesError = InvalidParameters | UpstreamError

/** What a calendar page says: the municipality, and the days in the range. */
export interface Listed {
  /** As Afvalhulp's page title names it (`Gemeente Terneuzen`). */
  readonly tenant: string
  readonly entries: ReadonlyArray<Entry>
}

const EntryOrder: Order.Order<Entry> = Order.combine(
  Order.mapInput(PlainDate.Order, (e: Entry) => e.date),
  Order.mapInput(Order.String, (e: Entry) => e.product)
)

/** The entries between two dates (inclusive), each once, in order. */
export const inRange = (
  entries: ReadonlyArray<Entry>,
  range: { readonly from: PlainDate.PlainDate; readonly to: PlainDate.PlainDate }
): ReadonlyArray<Entry> =>
  Arr.sort(
    Arr.dedupeWith(
      Arr.filter(entries, (e) => e.date >= range.from && e.date <= range.to),
      (a, b) => a.date === b.date && a.product === b.product
    ),
    EntryOrder
  )

/**
 * The collections for an address between two dates (inclusive). Days
 * Afvalhulp has not published are simply absent.
 */
export const schedules = (answers: Answers) =>
  Effect.fn("MijnAfvalhulp.schedules")(function*(
    query: Collector.ScheduleQuery
  ): Effect.fn.Return<Listed, SchedulesError> {
    yield* Effect.annotateCurrentSpan({ from: query.from, to: query.to })
    if (query.from > query.to) {
      return yield* new InvalidParameters({ message: `The range starts (${query.from}) after it ends (${query.to})` })
    }
    const calendar = yield* answers.get(yield* keyFromId(query.addressId))
    return { tenant: calendar.tenant, entries: inRange(calendar.entries, query) }
  })
