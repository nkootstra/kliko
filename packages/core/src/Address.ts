/**
 * Addresses: what a person types (`AddressInput`), what is looked up
 * (`AddressQuery`) and what a collector knows (`Address`).
 */
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as SchemaIssue from "effect/SchemaIssue"
import { AddressField, InvalidParameters } from "./errors.ts"
import { HouseLetter, HouseNumber, HouseNumberAddition } from "./HouseNumber.ts"
import { PostCode } from "./PostCode.ts"

/** The collector's own id for an address: the key for its calendar lookups. */
export const AddressId = Schema.NonEmptyString.pipe(Schema.brand("AddressId"))
export type AddressId = typeof AddressId.Type

export const Address = Schema.Struct({
  id: AddressId,
  street: Schema.String,
  houseNumber: Schema.String,
  /** `null` when the address has none. */
  houseLetter: Schema.NullOr(Schema.String),
  /** `null` when the address has none. */
  addition: Schema.NullOr(Schema.String),
  postCode: Schema.String,
  city: Schema.String
})
export interface Address extends Schema.Schema.Type<typeof Address> {}

/** What to look up. `houseLetter`/`addition` select one unit of a building. */
export const AddressQuery = Schema.Struct({
  postCode: PostCode,
  houseNumber: HouseNumber,
  houseLetter: Schema.optionalKey(HouseLetter),
  addition: Schema.optionalKey(HouseNumberAddition)
})
export interface AddressQuery extends Schema.Schema.Type<typeof AddressQuery> {}

/**
 * `Teststraat 1A-2, 0000ZZ Testdorp`. A collector whose API names neither
 * street nor town (Rd4) leaves them blank rather than inventing them, and the
 * address reads `1A-2, 0000ZZ`.
 */
export const format = (address: Address): string => {
  const letter = address.houseLetter ?? ""
  const addition = address.addition === null ? "" : `-${address.addition}`
  const street = address.street.trim() === "" ? "" : `${address.street} `
  const city = address.city.trim() === "" ? "" : ` ${address.city}`
  return `${street}${address.houseNumber}${letter}${addition}, ${address.postCode}${city}`
}

/** `0000ZZ 1A-2`, for messages about a query. */
export const formatQuery = (query: {
  readonly postCode: string
  readonly houseNumber: string
  readonly houseLetter?: string | undefined
  readonly addition?: string | undefined
}): string =>
  `${query.postCode} ${query.houseNumber}${query.houseLetter ?? ""}${query.addition === undefined ? "" : `-${query.addition}`}`

/** Raw, unvalidated address input, as a person or an LLM types it. */
export interface AddressInput {
  readonly postCode: string
  readonly houseNumber: string | number
  readonly houseLetter?: string | undefined
  readonly addition?: string | undefined
}

const decodeQuery = Schema.decodeUnknownEffect(AddressQuery)

const issuesOf = SchemaIssue.makeFormatterStandardSchemaV1()
const isField = Schema.is(AddressField)

/** The address part a failed decode is about: the first issue's path, read structurally, never from its text. */
const fieldOf = (issue: SchemaIssue.Issue): AddressField | undefined => {
  const key = issuesOf(issue).issues[0]?.path?.[0]
  return isField(key) ? key : undefined
}

const nonBlank = (value: string | undefined): value is string => value !== undefined && value.trim() !== ""

/** Validates and normalizes raw input (`0000 zz`, `1`, `a`) into a query. */
export const toQuery = Effect.fn("Address.toQuery")(function*(input: AddressInput) {
  return yield* decodeQuery({
    postCode: input.postCode,
    houseNumber: String(input.houseNumber).trim(),
    ...(nonBlank(input.houseLetter) ? { houseLetter: input.houseLetter } : {}),
    ...(nonBlank(input.addition) ? { addition: input.addition } : {})
  }).pipe(Effect.mapError((error) => {
    const field = fieldOf(error.issue)
    return new InvalidParameters({ message: error.message, ...(field === undefined ? {} : { field }) })
  }))
})
