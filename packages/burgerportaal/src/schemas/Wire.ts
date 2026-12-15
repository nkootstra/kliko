/**
 * The JSON BurgerPortaal's data API and Google's sign-in hosts return, as the
 * SDK reads it. Only the fields Kliko needs are declared; the rest is ignored
 * and never kept (coordinates, BurgerPortaal's own ids for a pickup, its
 * organisation id, the anonymous account's uid).
 *
 * Observed December 2026, all seven organisations:
 *
 * - Address lookup, `GET /exposed/organisations/{org}/address?zipcode=&housenumber=`:
 *   status 200 and a list of every unit under that number, one row each, with
 *   the letter or addition in one field (`addition`: `""`, `"A"`, `"12"`), the
 *   street, town and the CBS code of the municipality (`municipalityId`,
 *   `"0344"`). An address BurgerPortaal does not know: `[]`.
 * - Calendar, `GET /exposed/organisations/{org}/address/{addressId}/calendar`:
 *   status 200 and a list of pickups, from the first day of the current month
 *   through the last published day (31 December 2027 in December 2026), each
 *   with the day three times over: `year`, `month`, `day` and `collectionDate`
 *   (`"2027-01-04T00:00:00.000Z"`), and the stream's code (`fraction`). An
 *   address with no pickups at all: status 204, no body.
 *
 * The reader fails closed: a pickup whose `collectionDate` is not midnight UTC
 * of the day its `year`, `month` and `day` name fails the whole answer, so a
 * shift of time zone (an Amsterdam midnight written as 23:00 UTC the day
 * before) is an error, never every day off by one. Failures say where, never
 * what.
 */
import { PlainDate } from "@kliko/core"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

/** A number of seconds, as Google writes it: a string of digits. */
const Seconds = Schema.String.check(Schema.isPattern(/^\d{1,7}$/))

/** Google Identity Toolkit's answer to an anonymous sign-up (`accounts:signUp`). */
export const SignUpResponse = Schema.Struct({
  idToken: Schema.NonEmptyString,
  refreshToken: Schema.NonEmptyString,
  expiresIn: Seconds
})
export interface SignUpResponse extends Schema.Schema.Type<typeof SignUpResponse> {}

/** Google Secure Token's answer to a refresh (`/v1/token`, `grant_type=refresh_token`). */
export const RefreshResponse = Schema.Struct({
  id_token: Schema.NonEmptyString,
  refresh_token: Schema.NonEmptyString,
  expires_in: Seconds
})
export interface RefreshResponse extends Schema.Schema.Type<typeof RefreshResponse> {}

/** One unit under a house number, as the address lookup lists it. */
export const AddressRow = Schema.Struct({
  addressId: Schema.NonEmptyString,
  addition: Schema.String,
  zipcode: Schema.String,
  street: Schema.String,
  city: Schema.String,
  housenumber: Schema.Int,
  municipalityId: Schema.String
})
export interface AddressRow extends Schema.Schema.Type<typeof AddressRow> {}

export const AddressRows = Schema.Array(AddressRow)

/** One pickup as the calendar lists it. */
export const RawPickup = Schema.Struct({
  year: Schema.Int,
  month: Schema.Int,
  day: Schema.Int,
  collectionDate: Schema.String,
  fraction: Schema.NonEmptyString
})
export interface RawPickup extends Schema.Schema.Type<typeof RawPickup> {}

export const RawPickups = Schema.Array(RawPickup)

/** One collection: a day and BurgerPortaal's code for the stream (`GFT`, `PAPIER`, `REST-GFTe`). */
export interface Entry {
  readonly date: PlainDate.PlainDate
  readonly fraction: string
}

/** Why an answer could not be read: where, never what (no date, stream or address). */
export class WireProblem extends Schema.TaggedError<WireProblem>()("WireProblem", {
  issue: Schema.String
}) {}

/** Midnight UTC of a day, the only time BurgerPortaal was seen to write. */
const MIDNIGHT_UTC = /^(\d{4})-(\d{2})-(\d{2})T00:00:00(?:\.000)?Z$/

/** The day a pickup is on, if its four fields agree. */
export const readPickup = (pickup: RawPickup): Effect.Effect<Entry, WireProblem> => {
  const match = MIDNIGHT_UTC.exec(pickup.collectionDate)
  if (match === null) return Effect.fail(new WireProblem({ issue: "a pickup's collectionDate is not midnight UTC" }))
  const agrees = Number(match[1]) === pickup.year && Number(match[2]) === pickup.month && Number(match[3]) === pickup.day
  if (!agrees) return Effect.fail(new WireProblem({ issue: "a pickup's collectionDate disagrees with its year, month and day" }))
  return Option.match(PlainDate.fromParts(pickup), {
    onNone: () => Effect.fail(new WireProblem({ issue: "a pickup date is not a real date" })),
    onSome: (date) => Effect.succeed<Entry>({ date, fraction: pickup.fraction })
  })
}

/** Every pickup the calendar lists, in BurgerPortaal's order. */
export const entriesOf = (pickups: ReadonlyArray<RawPickup>): Effect.Effect<ReadonlyArray<Entry>, WireProblem> =>
  Effect.forEach(pickups, readPickup)
