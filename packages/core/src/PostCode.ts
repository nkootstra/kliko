/**
 * A Dutch postcode, normalized to `1234AB`.
 *
 * Input may be lowercase and may carry one space (`1234 ab`); the upstream API
 * only matches the compact uppercase form, so normalizing is not cosmetic: a
 * spaced postcode silently comes back as "address not found".
 */
import * as Schema from "effect/Schema"
import * as SchemaGetter from "effect/SchemaGetter"

/** The canonical form: four digits, two uppercase letters. */
export const PostCodeCanonical = Schema.String.check(
  Schema.isPattern(/^\d{4}[A-Z]{2}$/, { expected: "a Dutch postcode like 1234AB" })
).pipe(Schema.brand("PostCode"))

/**
 * Decodes `"1234ab"`, `"1234 AB"` or `" 1234AB "` into `1234AB`. Encodes back
 * to the canonical form.
 */
export const PostCode = Schema.String.check(
  Schema.isPattern(/^\s*\d{4}\s?[A-Za-z]{2}\s*$/, { expected: "a Dutch postcode like 1234AB" })
).pipe(
  Schema.decodeTo(PostCodeCanonical, {
    decode: SchemaGetter.transform((input: string) => input.replace(/\s+/g, "").toUpperCase()),
    encode: SchemaGetter.transform((postCode: string) => postCode)
  })
)
export type PostCode = typeof PostCode.Type
