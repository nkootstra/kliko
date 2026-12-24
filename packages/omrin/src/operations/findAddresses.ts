/**
 * The address lookup, and putting an address in a session the way Omrin's own
 * form does.
 *
 * Omrin's lookup (`/api/postcodeapi/…`) says whether it knows an address, and
 * gives the letter and addition in its own form (`A   1`), which the form
 * must be sent exactly. The SDK accepts the answer only when it names the
 * number and postcode asked for, and exactly the letter and addition asked
 * for (see `Wire.sameSuffix`); a lookup that answers with another unit is not
 * found. It never drops a letter or addition to find a calendar: Omrin's
 * lookup and form both answer a made-up one with nothing (0 of 28 in
 * December 2026, see `VERIFICATION.md`).
 *
 * Finding an address asks the lookup, then the form, then the result page, in
 * one session. The calendar it reads is kept for a moment (see `pages.ts`), so
 * the question that follows does not ask again.
 *
 * The result page names no address in text, but its download links name the
 * one the session holds, exactly as the form was sent: they must name the
 * postcode, number and suffix sent, or the page is an answer about another
 * address and is refused.
 *
 * The address id is the postcode, number, letter and addition
 * (`0000ZZ:1:A:2`), built by the SDK. Omrin's own id is never kept.
 */
import { Address, AddressKey, type AddressNotFound, Collector, type InvalidParameters } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import { type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import { type Calendar, readResult } from "../schemas/Page.ts"
import { type Lookup, readSuffix, sameSuffix } from "../schemas/Wire.ts"
import type { Session, Sessions } from "./session.ts"

/** The address asked for: postcode (`0000ZZ`), number, letter and addition (each in capitals, or empty). */
export interface Key {
  readonly postCode: string
  readonly houseNumber: string
  readonly letter: string
  readonly addition: string
}

export const keyOf = (query: Address.AddressQuery): Key => ({
  postCode: query.postCode,
  houseNumber: String(query.houseNumber),
  letter: (query.houseLetter ?? "").toUpperCase(),
  addition: (query.addition ?? "").toUpperCase()
})

/** An address id: postcode, number, letter and addition, `0000ZZ:1:A:2`. The SDK builds them and accepts only those. */
const Id = AddressKey.make(
  ["postCode", "houseNumber", "letter", "addition"],
  {
    postCode: /\d{4}[A-Z]{2}/,
    houseNumber: /[1-9]\d{0,4}/,
    letter: /[A-Z]?/,
    addition: /[A-Z0-9]{0,4}/
  },
  "not an Omrin address id"
)

export const idOf = (key: Key): Address.AddressId => Id.encode(key)

/** The address an id names, refusing anything the SDK did not build. */
export const keyFromId = (id: string): Effect.Effect<Key, InvalidParameters> => Id.decode(id)

/** `LEEUWARDEN` → `Leeuwarden`; mixed case stays. */
export const townCase = (town: string): string =>
  town === town.toUpperCase()
    ? town.toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (_, sep: string, letter: string) => sep + letter.toUpperCase())
    : town

/** The postcode as compared: without spaces, in capitals. */
const compact = (postCode: string): string => postCode.replace(/\s+/g, "").toUpperCase()

/**
 * Whether the page echoes the suffix that was sent: exactly, or none for a
 * suffix of blanks alone. Omrin's lookup writes some homes without a letter or
 * addition with blanks as their suffix (Nunspeet, December 2026), the form
 * sends them back as Omrin wrote them, and the page's links name no addition:
 * the same home, as `readSuffix` already reads it. Nothing else is spelled
 * alike: a letter or addition must be echoed exactly.
 */
const sameAddition = (echoed: string, sent: string): boolean => echoed === sent || (echoed.trim() === "" && sent.trim() === "")

/** An address in a session: what the lookup said, and the result page. */
export interface Entered {
  readonly lookup: Lookup
  readonly calendar: Calendar
}

/**
 * Looks the key's address up. None when Omrin does not know exactly that
 * unit; an answer about another number or postcode is an error.
 */
export const identify: (session: Session, key: Key) => Effect.Effect<Option.Option<Lookup>, UpstreamError> = Effect.fn("Omrin.identify")(function*(
  session: Session,
  key: Key
): Effect.fn.Return<Option.Option<Lookup>, UpstreamError> {
  const found = yield* session.lookup(key.postCode, key.houseNumber, `${key.letter}${key.addition}`)
  if (Option.isNone(found)) return Option.none()
  const lookup = found.value
  // The lookup answers for the number and postcode asked, or it is not an answer Kliko can use.
  if (String(lookup.houseNr) !== key.houseNumber || compact(lookup.zipcode) !== key.postCode) {
    return yield* new UpstreamDecodeError({ operation: "lookup", issue: "an answer about another number or postcode" })
  }
  const suffix = readSuffix(lookup.houseNrAddition)
  if (Option.isNone(suffix)) return yield* new UpstreamDecodeError({ operation: "lookup", issue: "a suffix not in the expected form" })
  // Another unit than the one asked for: Omrin does not know this one.
  return sameSuffix(suffix.value, key) ? Option.some(lookup) : Option.none()
})

/** What one session says about an address: unknown to the lookup, Omrin's unknown-address page, or its calendar. */
export type Entry = Data.TaggedEnum<{
  NotInLookup: {}
  UnknownPage: {}
  Known: { readonly entered: Entered }
}>
export const Entry = Data.taggedEnum<Entry>()

/**
 * Looks the key's address up and, if Omrin knows exactly that unit, puts it
 * in the session and reads the result page.
 */
export const enterOnce: (session: Session, key: Key) => Effect.Effect<Entry, UpstreamError> = Effect.fn("Omrin.enterOnce")(function*(
  session: Session,
  key: Key
): Effect.fn.Return<Entry, UpstreamError> {
  const found = yield* identify(session, key)
  if (Option.isNone(found)) return Entry.NotInLookup()
  const lookup = found.value
  const addition = lookup.houseNrAddition ?? ""
  yield* session.submit(yield* session.form, { postCode: key.postCode, houseNumber: key.houseNumber, addition })
  const read = readResult(yield* session.result)
  if (Result.isFailure(read)) return yield* new UpstreamDecodeError({ operation: "result", issue: read.failure })
  const calendar = read.success
  // The session must hold exactly what was sent; the page lists a year for every address Omrin knows.
  const echo = calendar.echo
  // Two different pages, told apart in fixed words: one with no download link at all, and one whose links name another address.
  if (Option.isNone(echo)) return yield* new UpstreamDecodeError({ operation: "result", issue: "the page has no download links" })
  if (compact(echo.value.zipCode) !== key.postCode || echo.value.houseNumber !== key.houseNumber || !sameAddition(echo.value.addition, addition)) {
    return yield* new UpstreamDecodeError({ operation: "result", issue: "the page names another address than was sent" })
  }
  // Omrin's own "unknown address" page: its calendar does not know the address, whatever the lookup said.
  if (calendar.unknown) return Entry.UnknownPage()
  if (!Arr.isReadonlyArrayNonEmpty(calendar.years)) {
    return yield* new UpstreamDecodeError({ operation: "result", issue: "the page lists no year for a known address" })
  }
  return Entry.Known({ entered: { lookup, calendar } })
})

/** One session's calendar for the key's address; none when Omrin does not know it (either way). */
export const enter = (session: Session, key: Key): Effect.Effect<Option.Option<Entered>, UpstreamError> =>
  Effect.map(enterOnce(session, key), (entry) =>
    Entry.$match(entry, {
      NotInLookup: () => Option.none(),
      UnknownPage: () => Option.none(),
      Known: ({ entered }) => Option.some(entered)
    }))

export type FindAddressesError = AddressNotFound | UpstreamError

/**
 * The address the query names, as Omrin knows it. Not known, or not with
 * that letter or addition, is {@link AddressNotFound}; an answer about another
 * address is unreadable, never a substitute.
 *
 * Omrin's lookup knows some addresses its calendar does not, so the calendar
 * page is read too, in the same session. When the form gives Omrin's exact
 * "unknown address" page, a second session of its own asks again, so that one
 * bad render during an outage never becomes a cached "not found": the same
 * page again is not found, a calendar is the address, and anything else
 * (the lookup no longer knowing it, an error) is unreadable. A known page
 * whose years have no day yet is found (its days are not published), and any
 * other page without a year is unreadable.
 */
export const findAddresses = (sessions: Sessions, keep: (key: Key, entered: Entered) => Effect.Effect<void>) =>
  Effect.fn("Omrin.findAddresses")(function*(
    query: Address.AddressQuery
  ): Effect.fn.Return<Address.Address, FindAddressesError> {
    const key = keyOf(query)
    // The lookup, then the calendar page: four requests in one session (one when the lookup does not know it).
    const once = Effect.flatMap(sessions, (session) => enterOnce(session, key))
    const first = yield* once
    const known = yield* Entry.$match(first, {
      NotInLookup: () => Effect.succeedNone,
      Known: ({ entered }) => Effect.succeedSome(entered),
      // Omrin's unknown-address page: confirmed once more in a new session before it is "not found".
      UnknownPage: () =>
        Effect.flatMap(once, (second): Effect.Effect<Option.Option<Entered>, UpstreamError> =>
          Entry.$match(second, {
            UnknownPage: () => Effect.succeedNone,
            Known: ({ entered }) => Effect.succeedSome(entered),
            NotInLookup: () =>
              Effect.fail(new UpstreamDecodeError({ operation: "lookup", issue: "the lookup changed its answer between two sessions" }))
          }))
    })
    if (Option.isNone(known)) return yield* Collector.notFoundFor(query)
    yield* keep(key, known.value)
    const lookup = known.value.lookup
    return {
      id: idOf(key),
      street: lookup.street.trim(),
      houseNumber: query.houseNumber,
      houseLetter: query.houseLetter ?? null,
      addition: query.addition ?? null,
      postCode: query.postCode,
      city: townCase(lookup.city.trim())
    }
  })
