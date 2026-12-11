/**
 * House number parts of a Dutch address: `31`, `31A`, `31A-2`.
 *
 * Upstream treats the letter as a prefix filter: asking for `12` returns the
 * house plus every unit (`12A-1`, `12B-3`, …). The SDK picks the exact match
 * itself, so all three parts are modelled.
 */
import * as Schema from "effect/Schema"
import * as SchemaGetter from "effect/SchemaGetter"

/** Digits only, no leading zero, at most five digits. */
export const HouseNumber = Schema.String.check(
  Schema.isPattern(/^[1-9]\d{0,4}$/, { expected: "a house number made of digits, like 31" })
).pipe(Schema.brand("HouseNumber"))
export type HouseNumber = typeof HouseNumber.Type

/** One uppercase letter. Decodes a lowercase letter too. */
export const HouseLetter = Schema.String.check(
  Schema.isPattern(/^\s*[A-Za-z]\s*$/, { expected: "a single house letter, like A" })
).pipe(
  Schema.decodeTo(
    Schema.String.check(Schema.isPattern(/^[A-Z]$/)).pipe(Schema.brand("HouseLetter")),
    {
      decode: SchemaGetter.transform((input: string) => input.trim().toUpperCase()),
      encode: SchemaGetter.transform((letter: string) => letter)
    }
  )
)
export type HouseLetter = typeof HouseLetter.Type

/** A unit suffix such as the `2` in `12A-2`. Up to four letters or digits. */
export const HouseNumberAddition = Schema.String.check(
  Schema.isPattern(/^\s*[A-Za-z0-9]{1,4}\s*$/, { expected: "a house number addition, like 2" })
).pipe(
  Schema.decodeTo(
    Schema.String.check(Schema.isPattern(/^[A-Z0-9]{1,4}$/)).pipe(Schema.brand("HouseNumberAddition")),
    {
      decode: SchemaGetter.transform((input: string) => input.trim().toUpperCase()),
      encode: SchemaGetter.transform((addition: string) => addition)
    }
  )
)
export type HouseNumberAddition = typeof HouseNumberAddition.Type
