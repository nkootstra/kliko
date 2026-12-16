/**
 * What the SDK reads from Afvalhulp's pages. The pages are untrusted HTML:
 * nothing in them is executed or followed, and each value is read with a
 * narrow pattern.
 *
 * - The address form (`GET /postcode`) carries the form's CSRF token,
 *   `<input type="hidden" name="_token" value="…">`, and after a refused
 *   address one of Afvalhulp's two refusal texts.
 * - The calendar page (`GET /pickup-schedule`) names the address in the
 *   session, `De onderstaande data heeft betrekking op het adres
 *   <b>Teststraat 1-A, 0000ZZ, Testdorp</b>`, the municipality in its title,
 *   `Ledigingsschema – Gemeente Terneuzen – Afvalhulp`, and holds the
 *   calendar in a Livewire snapshot (see `Wire.ts`).
 *
 * An address is read only against the one asked for: the number and postcode
 * must be the ones asked, so a street name that ends in digits is never taken
 * for the number. What follows the number after a hyphen, before the comma,
 * is the letter and addition, compared together in capitals (`A2`).
 */
import * as Arr from "effect/Array"
import * as Option from "effect/Option"
import { NOT_SERVED_MESSAGE, UNKNOWN_ADDRESS_MESSAGE } from "./Wire.ts"

const ENTITIES: Readonly<Record<string, string>> = {
  "&amp;": "&",
  "&#039;": "'",
  "&#39;": "'",
  "&quot;": "\"",
  "&lt;": "<",
  "&gt;": ">",
  "&nbsp;": " "
}

/** Decodes the entities Laravel writes in text and attributes, in one pass; leaves others as they are. */
export const decodeEntities = (text: string): string =>
  text.replace(/&(?:amp|#0?39|quot|lt|gt|nbsp);/g, (entity) => ENTITIES[entity] ?? entity)

const clean = (text: string): string => decodeEntities(text).replace(/\s+/g, " ").trim()

/** The address asked for: postcode (`0000ZZ`), number, and letter and addition together (`A2`, or empty). */
export interface Key {
  readonly postCode: string
  readonly houseNumber: string
  readonly suffix: string
}

/** An address as Afvalhulp writes it, read against the {@link Key} asked for. */
export interface Written {
  readonly street: string
  readonly suffix: string
  readonly city: string
}

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/**
 * The street, suffix and town of an address written for this postcode and
 * number (`Teststraat 1-A, 0000ZZ, Testdorp`); none when it is written for
 * another, or not in the expected form.
 */
export const readWritten = (text: string, key: Pick<Key, "postCode" | "houseNumber">): Option.Option<Written> => {
  const pattern = new RegExp(
    `^(.+) ${escape(key.houseNumber)}(-[A-Za-z0-9]+(?:[- ][A-Za-z0-9]+)*)?, ${escape(key.postCode)}, (.+)$`
  )
  return Option.map(Option.fromNullishOr(pattern.exec(clean(text))), ([, street = "", suffix = "", town = ""]) => ({
    street,
    suffix: suffix.replace(/[- ]/g, "").toUpperCase(),
    city: town
  }))
}

const TOKEN = /<input\b[^>]*\bname="_token"[^>]*\bvalue="([A-Za-z0-9]{20,128})"/

/** The address form's CSRF token. */
export const readToken = (html: string): Option.Option<string> => Option.fromNullishOr(TOKEN.exec(html)?.[1])

/** Why the address form refused: Afvalhulp's own words only. */
export type Refusal = "Unknown" | "NotServed"

/** Which of Afvalhulp's two refusals the form shows, if one. */
export const readRefusal = (html: string): Option.Option<Refusal> => {
  const text = clean(html.replace(/<[^>]*>/g, " "))
  const unknown = text.includes(UNKNOWN_ADDRESS_MESSAGE)
  const notServed = text.includes(NOT_SERVED_MESSAGE)
  return unknown === notServed ? Option.none() : Option.some(unknown ? "Unknown" : "NotServed")
}

const HEADING = /betrekking op het adres\s*<b>([^<]*)<\/b>/
const TITLE = /<title>\s*Ledigingsschema\s*(?:–|&ndash;)\s*([^<]+?)\s*(?:–|&ndash;)\s*Afvalhulp\s*<\/title>/
const SNAPSHOT = /\bwire:snapshot="([^"]*)"/g

/** What the calendar page says about the session. */
export interface Page {
  /** The heading's address text, still to be read against the key. */
  readonly heading: string
  /** The municipality, as the title names it (`Gemeente Terneuzen`). */
  readonly tenant: string
  /** Every Livewire snapshot on the page, entities decoded: JSON still to be read. */
  readonly snapshots: ReadonlyArray<string>
}

/**
 * The issue for a page after an accepted address that has neither the address
 * heading nor the calendar title: another page, which Afvalhulp shows some
 * accepted addresses in place of their calendar (see `VERIFICATION.md`).
 */
export const NOT_A_CALENDAR_PAGE = "not a calendar page"

/** Which part of a calendar page is missing, in fixed words (for errors: never what the page says). */
export const missingParts = (html: string): string =>
  !html.includes("betrekking op het adres") && !/<title>[^<]*Ledigingsschema/.test(html)
    ? NOT_A_CALENDAR_PAGE
    : !HEADING.test(html)
    ? "the page's address heading is not in the form the SDK knows"
    : "the page's title names no municipality"

/** The heading, municipality and snapshots of a calendar page, if heading and title are both there. */
export const readPage = (html: string): Option.Option<Page> =>
  Option.map(
    Option.all({
      heading: Option.fromNullishOr(HEADING.exec(html)?.[1]),
      tenant: Option.fromNullishOr(TITLE.exec(html)?.[1])
    }),
    ({ heading, tenant }) => ({
      heading,
      tenant: clean(tenant),
      snapshots: Arr.map(Arr.fromIterable(html.matchAll(SNAPSHOT)), ([, snapshot = ""]) => decodeEntities(snapshot))
    })
  )
