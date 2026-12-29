/**
 * Reading the days from a calendar page: the calendar component's Livewire
 * snapshot (see `schemas/Wire.ts`), read strictly, as Afvalhulp's
 * municipality and every collection it lists. Pure, so the lookup (which
 * keeps what it read, see `answers.ts`) and the calendar read the same way.
 */
import { PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"
import { UpstreamDecodeError } from "../errors.ts"
import type { Page } from "../schemas/Page.ts"
import { COMPONENT, type Days, Named, NoDays, Snapshot } from "../schemas/Wire.ts"

/** One collection Afvalhulp lists: a product on a day. */
export interface Entry {
  readonly date: PlainDate.PlainDate
  readonly product: string
}

/** What a calendar page says: the municipality, and every listed collection. Nothing else of the page. */
export interface Calendar {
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

/** The municipality and every collection on a calendar page whose heading already named the address asked for. */
export const calendarOf: (page: Page) => Effect.Effect<Calendar, UpstreamDecodeError> = Effect.fn("MijnAfvalhulp.calendarOf")(
  function*(page: Page): Effect.fn.Return<Calendar, UpstreamDecodeError> {
    const snapshot = yield* readSnapshot(page.snapshots)
    return { tenant: page.tenant, entries: yield* entriesOf(snapshot.data.data) }
  }
)
