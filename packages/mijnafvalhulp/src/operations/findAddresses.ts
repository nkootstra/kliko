/**
 * The address lookup: submit the address to Afvalhulp's form, and check that
 * the session now holds exactly the address asked for.
 *
 * Afvalhulp's form takes a postcode, a number and one "Toevoeging" field, in
 * which the SDK sends the letter and addition together (`A`, `2`, `A2`).
 * Afvalhulp answers with a redirect: to its dashboard when it accepted the
 * address, back to the form when it refused it, where it says why. Only its
 * own two texts are read: "We kunnen dit adres niet vinden" is not found,
 * "nog niet beschikbaar voor deze postcode" is {@link PostcodeNotServed}.
 *
 * Then the calendar page must name the address asked for: number, letter and
 * addition, and postcode. Afvalhulp's address list is not the national one:
 * it can accept a number whose units it does not list. When the page names
 * the number without the letter or addition asked for, or with another one,
 * the address is not found: the SDK never drops a letter or addition to find
 * a calendar, and never shows the bare number's days for a unit.
 *
 * The address id is the postcode, number and suffix (`0000ZZ:1:A2`), built by
 * the SDK. Afvalhulp's session and its calendar file's URL are never kept.
 * The calendar the confirmed page lists is kept for a moment, decoded, for the
 * calendar read that follows (see `answers.ts`). A lookup always asks
 * Afvalhulp itself: it never reads a kept calendar, and it first drops the
 * one an earlier lookup kept for the address.
 */
import { Address, AddressKey, type AddressNotFound, Collector, type InvalidParameters } from "@kliko/core"
import * as Effect from "effect/Effect"
import * as Data from "effect/Data"
import * as Option from "effect/Option"
import { PostcodeNotServed, type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import { type Key, missingParts, type Page, readPage, readWritten, type Written } from "../schemas/Page.ts"
import type { Answers } from "./answers.ts"
import type { Session, Sessions } from "./session.ts"

/** The letter and addition as Afvalhulp compares them: together, in capitals (`A`, `2`, `A2`). */
export const suffixOf = (query: Address.AddressQuery): string => `${query.houseLetter ?? ""}${query.addition ?? ""}`.toUpperCase()

export const keyOf = (query: Address.AddressQuery): Key => ({
  postCode: query.postCode,
  houseNumber: query.houseNumber,
  suffix: suffixOf(query)
})

/** An address id: postcode, number and suffix, `0000ZZ:1:A2`. The SDK builds them and accepts only those. */
const Id = AddressKey.make(
  ["postCode", "houseNumber", "suffix"],
  { postCode: /\d{4}[A-Z]{2}/, houseNumber: /[1-9]\d{0,4}/, suffix: /[A-Z0-9]{0,8}/ },
  "not an Afvalhulp address id"
)

export const idOf = (key: Key): Address.AddressId => Id.encode(key)

/** The address an id names, refusing anything the SDK did not build. */
export const keyFromId = (id: string): Effect.Effect<Key, InvalidParameters> => Id.decode(id)

/** What a session confirmed about the address in it. */
export interface Entered {
  readonly written: Written
  readonly page: Page
}

/** What submitting an address came to. */
export type Outcome = Data.TaggedEnum<{
  Entered: { readonly entered: Entered }
  Unknown: {}
  NotServed: {}
}>
export const Outcome = Data.taggedEnum<Outcome>()

/** The session holds an address that is not the one asked for, or it was never read. */
const notConfirmed = (issue: string) => new UpstreamDecodeError({ operation: "page", issue })

/**
 * Puts the key's address in the session and confirms it: entered, unknown to
 * Afvalhulp (or not with that letter or addition), or a postcode it does not serve.
 */
export const enter: (session: Session, key: Key) => Effect.Effect<Outcome, UpstreamError> = Effect.fn(
  "MijnAfvalhulp.enter"
)(function*(
  session: Session,
  key: Key
): Effect.fn.Return<Outcome, UpstreamError> {
    const token = yield* session.form
    const submitted = yield* session.submit(token, { postCode: key.postCode, houseNumber: key.houseNumber, addition: key.suffix })
    if (submitted === "Refused") {
      const refusal = yield* session.refusal
      return refusal === "Unknown" ? Outcome.Unknown() : Outcome.NotServed()
    }
    const html = yield* session.page
    const page = yield* Option.match(readPage(html), {
      // Fixed texts: which part is missing, never what the page says.
      onNone: () => Effect.fail(notConfirmed(missingParts(html))),
      onSome: Effect.succeed
    })
    const written = readWritten(page.heading, key)
    if (Option.isNone(written)) return yield* notConfirmed("the page names another number or postcode")
    // The number, without the letter or addition asked for, or with another: not that address.
    if (written.value.suffix !== key.suffix) return Outcome.Unknown()
    return Outcome.Entered({ entered: { written: written.value, page } })
})

export type FindAddressesError = AddressNotFound | PostcodeNotServed | UpstreamError

/** An address Afvalhulp knows, and the municipality it puts it in. */
export interface Found {
  readonly address: Address.Address
  /** As Afvalhulp's page title names it (`Gemeente Terneuzen`). */
  readonly tenant: string
}

/**
 * The address the query names, as Afvalhulp knows it. Not known, or not with
 * that letter or addition, is {@link AddressNotFound}; an answer about another
 * address is unreadable, never a substitute. `answers` first forgets what an
 * earlier lookup kept for the address, then gets the confirmed page, to keep
 * its calendar for the calendar read that follows (see `answers.ts`).
 */
export const findAddresses = (sessions: Sessions, answers: Pick<Answers, "keep" | "forget">) =>
  Effect.fn("MijnAfvalhulp.findAddresses")(function*(
    query: Address.AddressQuery
  ): Effect.fn.Return<Found, FindAddressesError> {
    const key = keyOf(query)
    // Whatever this lookup comes to, an older calendar of the address no longer answers for it.
    yield* answers.forget(key)
    const outcome = yield* Effect.flatMap(sessions, (session) => enter(session, key))
    const { written, page } = yield* Outcome.$match(outcome, {
      Entered: ({ entered }) => Effect.succeed(entered),
      Unknown: () => Effect.fail(Collector.notFoundFor(query)),
      NotServed: () => Effect.fail(new PostcodeNotServed())
    })
    yield* answers.keep(key, page)
    return {
      tenant: page.tenant,
      address: {
        id: idOf(key),
        street: written.street,
        houseNumber: query.houseNumber,
        houseLetter: query.houseLetter ?? null,
        addition: query.addition ?? null,
        postCode: query.postCode,
        city: written.city
      }
    }
  })
