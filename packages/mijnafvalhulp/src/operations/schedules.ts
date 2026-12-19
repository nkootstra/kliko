/**
 * The calendar: the days in the calendar page's Livewire snapshot (see
 * `schemas/Wire.ts`).
 *
 * Afvalhulp publishes whole years: in December 2026 every address with
 * kerbside collections had days from January 2026 through December 2027.
 * The SDK reports exactly the days the snapshot lists and never extends a
 * pattern: the publication boundary is the last listed day, where
 * `knownUntil` in the core stops. (The calendar file the page links runs a
 * few days into the next year; the snapshot, which the page shows, does not.) An address the snapshot lists no day for at all has no
 * kerbside collections (Afvalhulp shows "(geen ophaaldagen)" for every month).
 *
 * Each call opens its own session, puts the address in it and confirms it
 * (see `findAddresses.ts`) before reading the days, so they are always those
 * of the address asked for.
 */
import { type Collector, InvalidParameters, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"
import { type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import { COMPONENT, type Days, Named, NoDays, Snapshot } from "../schemas/Wire.ts"
import { enter, keyFromId, Outcome } from "./findAddresses.ts"
import type { Sessions } from "./session.ts"

export type SchedulesError = InvalidParameters | UpstreamError

/** One collection Afvalhulp lists: a product on a day. */
export interface Entry {
  readonly date: PlainDate.PlainDate
  readonly product: string
}

/** What a calendar page says: the municipality, and the days in the range. */
export interface Listed {
  /** As Afvalhulp's page title names it (`Gemeente Terneuzen`). */
  readonly tenant: string
  readonly entries: ReadonlyArray<Entry>
}

const isNoDays = Schema.is(NoDays)

const unreadable = (issue: string) => new UpstreamDecodeError({ operation: "calendar", issue })

/** The calendar component's snapshot: exactly one on the page, read strictly. */
export const readSnapshot: (
  snapshots: ReadonlyArray<string>
) => Effect.Effect<Snapshot, UpstreamDecodeError> = Effect.fn("MijnAfvalhulp.readSnapshot")(function*(
  snapshots: ReadonlyArray<string>
): Effect.fn.Return<Snapshot, UpstreamDecodeError> {
  const named = Arr.filter(snapshots, (json) =>
    Option.exists(Schema.decodeUnknownOption(Schema.fromJsonString(Named))(json), (n) => n.memo.name === COMPONENT))
  const [only] = named
  if (only === undefined || named.length !== 1) return yield* unreadable(`${named.length} calendar snapshots on the page`)
  return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Snapshot))(only).pipe(
    // A fixed text: Schema's paths quote the snapshot's keys, which are upstream content.
    Effect.mapError(() => unreadable("the calendar snapshot is not in the form the SDK knows"))
  )
})

const isPlainDate = Schema.is(PlainDate.PlainDate)

/** A day key: a real date, filed under its own year (`2027`) and month number (`1` to `12`). */
const filedDate = (year: string, month: string, date: string): Option.Option<PlainDate.PlainDate> =>
  isPlainDate(date) && /^20\d{2}$/.test(year) && /^(?:[1-9]|1[0-2])$/.test(month) &&
    PlainDate.toParts(date).year === Number(year) && PlainDate.toParts(date).month === Number(month)
    ? Option.some(date)
    : Option.none()

/**
 * Every listed collection. A key that is not a year, a month number or a
 * date, or a day filed under another month, is unreadable: never skipped,
 * never moved.
 */
export const entriesOf: (days: Days) => Effect.Effect<ReadonlyArray<Entry>, UpstreamDecodeError> = Effect.fn(
  "MijnAfvalhulp.entriesOf"
)(function*(
  days: Days
): Effect.fn.Return<ReadonlyArray<Entry>, UpstreamDecodeError> {
  if (isNoDays(days)) return []
  const filed = Arr.flatMap(Record.toEntries(days[0]), ([year, [months]]) =>
    Arr.flatMap(Record.toEntries(months), ([month, [byDay]]) =>
      Arr.flatMap(Record.toEntries(byDay), ([key, [items]]) =>
        Arr.map(items, ([item]) => ({ date: filedDate(year, month, key), product: item.product })))))
  const readable = Arr.getSomes(Arr.map(filed, ({ date, product }) => Option.map(date, (d): Entry => ({ date: d, product }))))
  if (readable.length !== filed.length) return yield* unreadable("a day that is not a date under its own year and month")
  return readable
})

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
export const schedules = (sessions: Sessions) =>
  Effect.fn("MijnAfvalhulp.schedules")(function*(
    query: Collector.ScheduleQuery
  ): Effect.fn.Return<Listed, SchedulesError> {
    yield* Effect.annotateCurrentSpan({ from: query.from, to: query.to })
    if (query.from > query.to) {
      return yield* new InvalidParameters({ message: `The range starts (${query.from}) after it ends (${query.to})` })
    }
    const key = yield* keyFromId(query.addressId)
    const outcome = yield* Effect.flatMap(sessions, (session) => enter(session, key))
    // Found before, so an address Afvalhulp no longer knows, or whose postcode it no longer serves, is not "no
    // pickups": the calendar can't be read. Either refusal is about this address, not a changed page: `addressGone`.
    const entered = yield* Outcome.$match(outcome, {
      Entered: ({ entered }) => Effect.succeed(entered),
      Unknown: () => Effect.fail(new UpstreamDecodeError({ operation: "calendar", issue: "Afvalhulp no longer knows this address", reason: "addressGone" })),
      NotServed: () =>
        Effect.fail(new UpstreamDecodeError({ operation: "calendar", issue: "Afvalhulp no longer serves this postcode", reason: "addressGone" }))
    })
    const snapshot = yield* readSnapshot(entered.page.snapshots)
    const entries = yield* entriesOf(snapshot.data.data)
    return { tenant: entered.page.tenant, entries: inRange(entries, query) }
  })
