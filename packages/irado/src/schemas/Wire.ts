/**
 * The JSON that Irado's public `wsa/v1` namespace returns for
 * `GET /location/address/calendar/pickups?zipcode=&number=&extention=`, as the
 * SDK reads it. Only the fields Kliko needs are declared; the rest (the
 * address as Irado writes it, its area codes, the "next pickups" summary, the
 * list of stream names) is ignored and never kept.
 *
 * Observed December 2026 (Capelle aan den IJssel, Schiedam, Vlaardingen):
 *
 * - An address Irado does not know: `{"valid":false}`, status 200.
 * - An address it knows: `valid: true` and `calendar_data.pickups`, the days
 *   from today on, grouped by year, month and day (unpadded keys: `"2027"`,
 *   `"1"`, `"12"`), each day a list of pickups with the date as `DD/MM/YYYY`
 *   and Irado's stream name (`gft`, `papier`, `rest`).
 * - An address it knows without a bin at the door: `pickups` is `[]`, an
 *   empty PHP array, where a calendar is an object.
 *
 * The reader fails closed: a pickup whose date is not a real date, or does not
 * agree with the year, month and day it is filed under, fails the whole
 * answer, so a changed format is an error and never fewer days. Failures say
 * where, never what.
 */
import { PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"

/** One pickup as Irado sends it. `time` (midnight UTC, not Amsterdam) is ignored: `date` is the day. */
export const RawPickup = Schema.Struct({
  date: Schema.String,
  type: Schema.NonEmptyString,
  year: Schema.Int,
  month: Schema.Int,
  day: Schema.Int
})
export interface RawPickup extends Schema.Schema.Type<typeof RawPickup> {}

/** Pickups by year, month and day. */
export const Grid = Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Array(RawPickup))))
export type Grid = typeof Grid.Type

/** No pickups: PHP's empty array, `[]`. A non-empty list is not a calendar Kliko knows. */
export const NoPickups = Schema.Tuple([])

/** An address Irado knows. */
export const Known = Schema.Struct({
  valid: Schema.Literal(true),
  calendar_data: Schema.Struct({
    pickups: Schema.Union([Grid, NoPickups])
  })
})
export interface Known extends Schema.Schema.Type<typeof Known> {}

/** An address Irado does not know. */
export const Unknown = Schema.Struct({ valid: Schema.Literal(false) })

export const PickupsResponse = Schema.Union([Known, Unknown])
export type PickupsResponse = typeof PickupsResponse.Type

/** One collection: a day and Irado's stream name (`gft`, `papier`, `rest`). */
export interface Entry {
  readonly date: PlainDate.PlainDate
  readonly type: string
}

/** Why an answer could not be read: where, never what (no date, stream or address). */
export class WireProblem extends Schema.TaggedError<WireProblem>()("WireProblem", {
  issue: Schema.String
}) {}

const DATE = /^(\d{2})\/(\d{2})\/(\d{4})$/

const readPickup = (place: { readonly year: string; readonly month: string; readonly day: string }) =>
(pickup: RawPickup): Effect.Effect<Entry, WireProblem> => {
  const match = DATE.exec(pickup.date)
  const parts = match === null ? null : { year: Number(match[3]), month: Number(match[2]), day: Number(match[1]) }
  if (parts === null) return Effect.fail(new WireProblem({ issue: "a pickup date is not DD/MM/YYYY" }))
  const agrees = parts.year === pickup.year && parts.month === pickup.month && parts.day === pickup.day &&
    String(parts.year) === place.year && String(parts.month) === place.month && String(parts.day) === place.day
  if (!agrees) return Effect.fail(new WireProblem({ issue: "a pickup date disagrees with where it is filed" }))
  return Option.match(PlainDate.fromParts(parts), {
    onNone: () => Effect.fail(new WireProblem({ issue: "a pickup date is not a real date" })),
    onSome: (date) => Effect.succeed<Entry>({ date, type: pickup.type })
  })
}

const isNone = Schema.is(NoPickups)

/** Every pickup the calendar lists, in Irado's order. `[]` lists none. */
export const entriesOf = (pickups: Grid | readonly []): Effect.Effect<ReadonlyArray<Entry>, WireProblem> =>
  isNone(pickups)
    ? Effect.succeed([])
    : Effect.map(
      Effect.forEach(Record.toEntries(pickups), ([year, months]) =>
        Effect.forEach(Record.toEntries(months), ([month, days]) =>
          Effect.forEach(Record.toEntries(days), ([day, list]) =>
            Effect.forEach(list, readPickup({ year, month, day }))))),
      (nested) => Arr.flatten(Arr.flatten(Arr.flatten(nested)))
    )
