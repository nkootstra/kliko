/**
 * The JSON that a Kliko Groep Container Manager portal returns for
 * `GET /MyKliko/wasteCalendarJSON/{clientId}/{postcode}/{number}`, as the SDK
 * reads it. Only the fields Kliko needs are declared; the rest
 * (`translations`, empty in every answer seen) is ignored and never kept.
 *
 * Observed December 2026 (Maassluis, Oude IJsselstreek):
 *
 * - An address the portal knows: status 200, `calendar` keyed by day
 *   (`YYYY-MM-DD`), each day an object keyed by the portal's stream code
 *   (`rest`, `papier`, `pbd`, `gft+e` in Oude IJsselstreek; `PMD`, `GFT` in
 *   Maassluis), each with `isException`: the day was moved from its usual
 *   one. The whole current year and the next are listed, past days included.
 * - An address it does not know, a made-up house number, or another client's
 *   id: status 412 with exactly {@link NotFound}'s body.
 *
 * The reader fails closed: a day key that is not a real `YYYY-MM-DD` date, a
 * day without a stream, or a stream without its `isException` flag fails the
 * whole answer, so a changed format is an error and never fewer days.
 * Failures say where, never what.
 */
import { PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"

/**
 * Kliko Groep's answer (status 412) for an address it does not know:
 * `{"attribute":"jsonInput","error":"invalidValue","messageImportant":false,"message":null}`.
 * Only this exact body means "not found"; any other 412 is an HTTP error.
 */
export const NotFound = Schema.Struct({
  attribute: Schema.Literal("jsonInput"),
  error: Schema.Literal("invalidValue"),
  messageImportant: Schema.Literal(false),
  message: Schema.Null
})

/** One stream on a day. `isException`: the day was moved from the usual one. */
export const RawStream = Schema.Struct({ isException: Schema.Boolean })

/** Streams by code, on one day. */
export const RawDay = Schema.Record(Schema.NonEmptyString, RawStream)
export type RawDay = typeof RawDay.Type

/** Days by `YYYY-MM-DD`. */
export const Grid = Schema.Record(Schema.String, RawDay)
export type Grid = typeof Grid.Type

/** No days at all: PHP's empty array, `[]`. A non-empty list is not a calendar Kliko knows. */
export const NoDays = Schema.Tuple([])

export const CalendarResponse = Schema.Struct({
  calendar: Schema.Union([Grid, NoDays])
})
export interface CalendarResponse extends Schema.Schema.Type<typeof CalendarResponse> {}

/** One collection: a day and the portal's stream code (`rest`, `gft+e`, `PMD`). */
export interface Entry {
  readonly date: PlainDate.PlainDate
  readonly code: string
}

/** Why an answer could not be read: where, never what (no date, stream or address). */
export class WireProblem extends Schema.TaggedError<WireProblem>()("WireProblem", {
  issue: Schema.String
}) {}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/

const readDay = ([key, streams]: readonly [string, RawDay]): Effect.Effect<ReadonlyArray<Entry>, WireProblem> => {
  const match = DATE.exec(key)
  if (match === null) return Effect.fail(new WireProblem({ issue: "a day is not YYYY-MM-DD" }))
  const [, year, month, day] = match
  const parts = { year: Number(year), month: Number(month), day: Number(day) }
  const codes = Record.keys(streams)
  if (!Arr.isReadonlyArrayNonEmpty(codes)) return Effect.fail(new WireProblem({ issue: "a day lists no stream" }))
  return Option.match(PlainDate.fromParts(parts), {
    onNone: () => Effect.fail(new WireProblem({ issue: "a day is not a real date" })),
    onSome: (date) => Effect.succeed(Arr.map(codes, (code): Entry => ({ date, code })))
  })
}

const isNone = Schema.is(NoDays)

/** Every collection the answer lists, in the portal's order. `[]` and `{}` list none. */
export const entriesOf = (calendar: Grid | readonly []): Effect.Effect<ReadonlyArray<Entry>, WireProblem> =>
  isNone(calendar)
    ? Effect.succeed([])
    : Effect.map(Effect.forEach(Record.toEntries(calendar), readDay), Arr.flatten)
