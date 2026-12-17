/**
 * The JSON the Montferland app API returns for
 * `GET /api/v1/Garbage/{postcode}/{number}/{suffix}`, as the SDK reads it.
 * Only the fields Kliko needs are declared; the rest (the API's own address
 * id above all) is ignored and never kept.
 *
 * The API's own description (its OpenAPI document): a `GarbageListResponse`
 * with `errorCode` (`0` is OK), `errorMessage`, the `address` it matched and
 * `collections`, the coming collections, each a `collectionDate` ("date only,
 * there is no time") and a `fraction` (`1` rest, `2` GFT, `3` paper, `10` PMD;
 * each a container).
 *
 * Observed December 2026, always with status 200 when a key is sent:
 *
 * - `0`: the address and its next few collections (three to seven, two to
 *   four weeks ahead), dates as `2027-01-04T00:00:00`, no past day. The API
 *   resolves addresses nationwide: outside Montferland the list is empty.
 * - `2002` ("Ongeldig adres"): an address it does not know, a made-up suffix,
 *   and every unit with an addition.
 * - `100` ("Geen toegang"): a wrong key. Without a key: status 400 and `{}`.
 *
 * The reader fails closed: a date that is not a real date, or carries a time
 * other than midnight, fails the whole answer, so a changed format is an
 * error and never fewer or shifted days. Failures say where, never what.
 */
import { PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

/** `errorCode` for an answer with the address and its collections. */
export const OK = 0

/** `errorCode` for an address the API does not know ("Ongeldig adres"). Only this exact code means "not found". */
export const ADDRESS_NOT_FOUND = 2002

/** `errorCode` for a refused key ("Geen toegang"), sent with status 200: a lasting failure, never "not found". */
export const NO_ACCESS = 100

/** The address the API matched, as it echoes it back. */
export const RawAddress = Schema.Struct({
  street: Schema.NullOr(Schema.String),
  houseNumber: Schema.String,
  houseNumberSuffix: Schema.NullOr(Schema.String),
  postalCode: Schema.String,
  city: Schema.NullOr(Schema.String)
})
export interface RawAddress extends Schema.Schema.Type<typeof RawAddress> {}

/** One coming collection. */
export const RawCollection = Schema.Struct({
  collectionDate: Schema.String,
  fraction: Schema.Int
})
export interface RawCollection extends Schema.Schema.Type<typeof RawCollection> {}

/** An answer with the address and its collections. */
export const Found = Schema.Struct({
  errorCode: Schema.Literal(OK),
  address: RawAddress,
  collections: Schema.Array(RawCollection)
})
export interface Found extends Schema.Schema.Type<typeof Found> {}

/** The API's answer for an address it does not know. */
export const Missing = Schema.Struct({
  errorCode: Schema.Literal(ADDRESS_NOT_FOUND)
})

/** The API's answer for a key it refuses. */
export const Refused = Schema.Struct({
  errorCode: Schema.Literal(NO_ACCESS)
})

/** One collection: a day and the API's fraction number. */
export interface Entry {
  readonly date: PlainDate.PlainDate
  readonly fraction: number
}

/** Why an answer could not be read: where, never what (no date or address). */
export class WireProblem extends Schema.TaggedError<WireProblem>()("WireProblem", {
  issue: Schema.String
}) {}

/** `2027-01-05T00:00:00`, as the API writes a day; a fraction of a second of zeros is accepted. */
const DATE = /^(\d{4})-(\d{2})-(\d{2})T00:00:00(?:\.0+)?$/

const readCollection = (raw: RawCollection): Effect.Effect<Entry, WireProblem> => {
  const match = DATE.exec(raw.collectionDate)
  if (match === null) return Effect.fail(new WireProblem({ issue: "a collectionDate is not a day at midnight" }))
  const [, year, month, day] = match
  return Option.match(PlainDate.fromParts({ year: Number(year), month: Number(month), day: Number(day) }), {
    onNone: () => Effect.fail(new WireProblem({ issue: "a collectionDate is not a real date" })),
    onSome: (date) => Effect.succeed({ date, fraction: raw.fraction })
  })
}

/** Every collection the answer lists, in the API's order. */
export const entriesOf = (collections: ReadonlyArray<RawCollection>): Effect.Effect<ReadonlyArray<Entry>, WireProblem> =>
  Effect.map(Effect.forEach(collections, readCollection), Arr.fromIterable)
