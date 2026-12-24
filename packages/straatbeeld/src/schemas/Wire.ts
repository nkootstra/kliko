/**
 * The JSON that a Straatbeeld deployment's API returns for
 * `POST /v1/waste-calendar` with `{ postal_code, house_number, house_letter }`,
 * as the SDK reads it. Only the fields Kliko needs are declared; the rest (the
 * address echoed back, the day's name, the stream's display name and icon,
 * the "first" sentence) is ignored and never kept.
 *
 * Observed December 2026 (Drimmelen):
 *
 * - A postcode with a calendar: status 200, `collections` grouped by year and
 *   month name (`"2026"`, `"December"`), each a list of days with the
 *   date as `YYYY-MM-DD` (`date.formatted`) and the streams collected that day
 *   (`data[].name`: `gft`, `papier`, `pbd`, `rest`). Only days from today
 *   through the end of the active year are listed. The month names are English
 *   or Dutch: the 2027 calendar arrived under Dutch ones (`"Januari"`), seen on
 *   24 December 2026.
 * - A postcode without one: status 422 with the message in {@link NO_DATA}.
 *
 * The reader fails closed: a day whose date is not a real date, or does not
 * agree with the year and month it is filed under, fails the whole answer, so
 * a changed format is an error and never fewer days. Failures say where, never
 * what.
 */
import { PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"

/** Straatbeeld's answer for a postcode it has no calendar for (status 422). Only this exact text means "no calendar". */
export const NO_DATA = "Geen afval data gevonden, controleer uw postcode en huisnummer."

export const NoData = Schema.Struct({ message: Schema.Literal(NO_DATA) })

/** One stream collected on a day. */
export const RawStream = Schema.Struct({ name: Schema.NonEmptyString })

/** One day as Straatbeeld sends it. */
export const RawDay = Schema.Struct({
  date: Schema.Struct({ formatted: Schema.String }),
  data: Schema.Array(RawStream)
})
export interface RawDay extends Schema.Schema.Type<typeof RawDay> {}

/** Days by year and month name, English or Dutch. */
export const Grid = Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Array(RawDay)))
export type Grid = typeof Grid.Type

/** No days at all: PHP's empty array, `[]`. A non-empty list is not a calendar Kliko knows. */
export const NoDays = Schema.Tuple([])

export const CalendarResponse = Schema.Struct({
  collections: Schema.Union([Grid, NoDays])
})
export interface CalendarResponse extends Schema.Schema.Type<typeof CalendarResponse> {}

/** One collection: a day and Straatbeeld's stream name (`gft`, `papier`, `pbd`, `rest`). */
export interface Entry {
  readonly date: PlainDate.PlainDate
  readonly name: string
}

/** Why an answer could not be read: where, never what (no date, stream or address). */
export class WireProblem extends Schema.TaggedError<WireProblem>()("WireProblem", {
  issue: Schema.String
}) {}

/** The English month keys, as Straatbeeld writes them. */
export const MONTHS: ReadonlyArray<string> = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December"
]

/** The Dutch month keys, as Straatbeeld writes them in Drimmelen's calendar for 2027. */
export const MONTHS_DUTCH: ReadonlyArray<string> = [
  "Januari",
  "Februari",
  "Maart",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Augustus",
  "September",
  "Oktober",
  "November",
  "December"
]

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/

const readDay = (year: string, month: string) => (day: RawDay): Effect.Effect<ReadonlyArray<Entry>, WireProblem> => {
  const match = DATE.exec(day.date.formatted)
  if (match === null) return Effect.fail(new WireProblem({ issue: "a date is not YYYY-MM-DD" }))
  const parts = { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) }
  if (String(parts.year) !== year || (MONTHS[parts.month - 1] !== month && MONTHS_DUTCH[parts.month - 1] !== month)) {
    return Effect.fail(new WireProblem({ issue: "a date disagrees with where it is filed" }))
  }
  return Option.match(PlainDate.fromParts(parts), {
    onNone: () => Effect.fail(new WireProblem({ issue: "a date is not a real date" })),
    onSome: (date) => Effect.succeed(Arr.map(day.data, (stream): Entry => ({ date, name: stream.name })))
  })
}

const isNone = Schema.is(NoDays)

/** Every collection the answer lists, in Straatbeeld's order. `[]` lists none. */
export const entriesOf = (collections: Grid | readonly []): Effect.Effect<ReadonlyArray<Entry>, WireProblem> =>
  isNone(collections)
    ? Effect.succeed([])
    : Effect.map(
      Effect.forEach(Record.toEntries(collections), ([year, months]) =>
        Effect.forEach(Record.toEntries(months), ([month, days]) => Effect.forEach(days, readDay(year, month)))),
      (nested) => Arr.flatten(Arr.flatten(Arr.flatten(nested)))
    )
