/**
 * The JSON of Omrin's address lookup, `GET /api/postcodeapi/{postcode}/{number}[/{suffix}]`,
 * which the calendar form on Omrin's site calls before it is sent. Only the
 * fields Kliko needs are declared; the rest (Omrin's own `id` for the address)
 * is ignored and never kept.
 *
 * Observed December 2026:
 *
 * - An address Omrin does not know: `204`, no body.
 * - An address it knows: `200`, `{"id":…,"street":"…","houseNr":1,"houseNrAddition":"",
 *   "zipcode":"0000ZZ","city":"…"}`.
 * - The suffix is matched loosely (`A1`, `A-1` and `A 1` find the same unit),
 *   and the answer gives Omrin's own form of it, which the form must send back
 *   exactly: a letter alone (`A`), an addition alone (`2`), or a letter and an
 *   addition right-aligned in four places (`A   1`, `A  12`).
 */
import * as Data from "effect/Data"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

/** An address Omrin's lookup knows. */
export const Lookup = Schema.Struct({
  street: Schema.String,
  houseNr: Schema.Int,
  houseNrAddition: Schema.NullOr(Schema.String),
  zipcode: Schema.String,
  city: Schema.String
})
export interface Lookup extends Schema.Schema.Type<typeof Lookup> {}

/**
 * A suffix as Omrin writes it: none; a letter and an addition written apart
 * (`A   1`); or one token, a letter, an addition, or both written together
 * (`A`, `2`, `A2`).
 */
export type Suffix = Data.TaggedEnum<{
  None: {}
  Split: { readonly letter: string; readonly addition: string }
  One: { readonly text: string }
}>
export const Suffix = Data.taggedEnum<Suffix>()

const SPLIT = /^([A-Z]) +([A-Z0-9]{1,4})$/
const ONE = /^[A-Z0-9]{1,5}$/

/**
 * Omrin's suffix, read strictly (in capitals; Omrin writes them so). None for
 * anything else, which the SDK treats as an answer it cannot read.
 */
export const readSuffix = (written: string | null): Option.Option<Suffix> => {
  const text = (written ?? "").trim().toUpperCase()
  if (text === "") return Option.some(Suffix.None())
  const split = SPLIT.exec(text)
  if (split !== null) {
    const [, letter, addition] = split
    return letter === undefined || addition === undefined ? Option.none() : Option.some(Suffix.Split({ letter, addition }))
  }
  return ONE.test(text) ? Option.some(Suffix.One({ text })) : Option.none()
}

/**
 * Whether Omrin's suffix is exactly the letter and addition asked for. A suffix
 * written apart must match each; one token must equal the two together (the
 * only reading Omrin's form leaves).
 */
export const sameSuffix = (suffix: Suffix, asked: { readonly letter: string; readonly addition: string }): boolean =>
  Suffix.$match(suffix, {
    None: () => asked.letter === "" && asked.addition === "",
    Split: (split) => split.letter === asked.letter && split.addition === asked.addition,
    One: (one) => one.text === `${asked.letter}${asked.addition}`
  })
