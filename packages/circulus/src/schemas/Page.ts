/**
 * The two things the SDK reads from Circulus's calendar page and unit list:
 * which address the session holds, and in which of Circulus's municipalities.
 *
 * The page is untrusted HTML: nothing in it is executed or followed. It names
 * the address in its heading, `Kalender: <span>Teststraat 1 A 2, 0000ZZ
 * Testdorp</span>`, and the municipality as `data-municipality-id="2"` on the
 * calendar element. A unit in the list of a number with several is written
 * the same way: `Teststraat 1 A 2, 0000ZZ TESTDORP`.
 *
 * An address is read only against the one asked for: the number and postcode
 * must be the ones asked, so a street name that ends in digits is never taken
 * for the number. What follows the number, before the comma, is the letter and
 * addition, compared together in capitals (`A2`), as Circulus writes them with
 * spaces between.
 */
import * as Option from "effect/Option"

const ENTITIES: Readonly<Record<string, string>> = {
  "&amp;": "&",
  "&#039;": "'",
  "&#39;": "'",
  "&quot;": "\"",
  "&lt;": "<",
  "&gt;": ">",
  "&nbsp;": " "
}

/** Decodes the few entities the page uses in text; leaves others as they are. */
export const decodeEntities = (text: string): string =>
  text.replace(/&(?:amp|#0?39|quot|lt|gt|nbsp);/g, (entity) => ENTITIES[entity] ?? entity)

const clean = (text: string): string => decodeEntities(text).replace(/\s+/g, " ").trim()

/** `APELDOORN` → `Apeldoorn`, `TWELLO` → `Twello`; mixed case stays. */
export const townCase = (town: string): string =>
  town === town.toUpperCase()
    ? town.toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (_, sep: string, letter: string) => sep + letter.toUpperCase())
    : town

/** The address asked for: postcode (`0000ZZ`), number, and letter and addition together (`A2`, or empty). */
export interface Key {
  readonly postCode: string
  readonly houseNumber: string
  readonly suffix: string
}

/** An address as Circulus writes it, read against the {@link Key} asked for. */
export interface Written {
  readonly street: string
  readonly suffix: string
  readonly city: string
}

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/**
 * The street, suffix and town of an address written for this postcode and
 * number; none when it is written for another, or not in the expected form.
 */
export const readWritten = (text: string, key: Pick<Key, "postCode" | "houseNumber">): Option.Option<Written> => {
  const postCode = `${escape(key.postCode.slice(0, 4))} ?${escape(key.postCode.slice(4))}`
  const pattern = new RegExp(`^(.+?) ${escape(key.houseNumber)}((?: [A-Za-z0-9]+)*), ${postCode} (.+)$`)
  return Option.map(Option.fromNullishOr(pattern.exec(clean(text))), ([, street = "", suffix = "", town = ""]) => ({
    street,
    suffix: suffix.replace(/ /g, "").toUpperCase(),
    city: townCase(town)
  }))
}

/**
 * Whether a unit is written for this postcode and number, whatever follows the
 * number. Circulus writes some units with more than a letter and addition there
 * (a word and a token with a slash, say): no letter or addition the SDK is asked
 * for can be written like that, so such a unit is never the one asked for.
 */
export const isForNumber = (text: string, key: Pick<Key, "postCode" | "houseNumber">): boolean => {
  const postCode = `${escape(key.postCode.slice(0, 4))} ?${escape(key.postCode.slice(4))}`
  return new RegExp(`^.+? ${escape(key.houseNumber)}(?: [^,]+)?, ${postCode} .+$`).test(clean(text))
}

/** What the calendar page says about the session. */
export interface Page {
  /** The heading's address text, still to be read against the key. */
  readonly heading: string
  /** Circulus's own number for the municipality (see `Registry.ts`). */
  readonly municipalityId: number
}

const HEADING = /Kalender:\s*<span\b[^>]*>([^<]*)<\/span>/
const MUNICIPALITY = /\bdata-municipality-id=["'](\d{1,4})["']/

/** The heading and municipality of a calendar page, if both are there. */
export const readPage = (html: string): Option.Option<Page> =>
  Option.map(
    Option.all({
      heading: Option.fromNullishOr(HEADING.exec(html)?.[1]),
      id: Option.fromNullishOr(MUNICIPALITY.exec(html)?.[1])
    }),
    ({ heading, id }) => ({ heading, municipalityId: Number(id) })
  )
