/**
 * The address lookup: register the number, choose the unit, and check that the
 * session now holds exactly the address asked for.
 *
 * Circulus knows an address by postcode and number. `POST
 * /register/zipcode.json` with those either puts the number in the session (it
 * has one unit) or lists its units, each with its own link. The SDK chooses
 * the one unit whose letter and addition are exactly the ones asked for; none
 * or several is not found. It never drops a letter or addition to find a
 * calendar.
 *
 * Then the calendar page must name the address asked for: number, letter and
 * addition, and postcode. This also covers a number Circulus holds as one
 * unit when the person asked for a letter: the page names the bare number, so
 * the letter is not confirmed and the address is not found. The page also
 * gives Circulus's number for the municipality, which the collector checks
 * against its registry (see `Client.ts`).
 *
 * The address id is the postcode, number and suffix (`0000ZZ:1:A2`), built by
 * the SDK. Circulus's own ids and the unit links are never kept.
 */
import { Address, type AddressNotFound, Collector, InvalidParameters } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import { type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import { decodeEntities, isForNumber, type Key, readPage, readWritten, type Written } from "../schemas/Page.ts"
import { RegisterResponse, UNKNOWN_ADDRESS_MESSAGE, type Unit } from "../schemas/Wire.ts"
import type { Session, Sessions } from "./session.ts"

/** The letter and addition as Circulus compares them: together, in capitals (`A`, `2`, `A2`). */
export const suffixOf = (query: Address.AddressQuery): string => `${query.houseLetter ?? ""}${query.addition ?? ""}`.toUpperCase()

export const keyOf = (query: Address.AddressQuery): Key => ({
  postCode: query.postCode,
  houseNumber: query.houseNumber,
  suffix: suffixOf(query)
})

/** An address id: postcode, number and suffix, `0000ZZ:1:A2`. The SDK builds them and accepts only those. */
const ID = /^(\d{4}[A-Z]{2}):([1-9]\d{0,4}):([A-Z0-9]{0,8})$/

export const idOf = (key: Key): Address.AddressId => Address.AddressId.make(`${key.postCode}:${key.houseNumber}:${key.suffix}`)

/** The address an id names, refusing anything the SDK did not build. */
export const keyFromId = (id: string): Effect.Effect<Key, InvalidParameters> => {
  const match = ID.exec(id)
  return match === null
    ? Effect.fail(new InvalidParameters({ message: "not a Circulus address id" }))
    : Effect.succeed({ postCode: match[1] ?? "", houseNumber: match[2] ?? "", suffix: match[3] ?? "" })
}

/** The session holds an address that is not the one asked for, or it was never read. */
const notConfirmed = (issue: string) => new UpstreamDecodeError({ operation: "page", issue })

/** What a session confirmed about the address in it. */
export interface Entered {
  readonly written: Written
  readonly municipalityId: number
}

/** What registering said: the street of a number with one unit, or the units of one with several. */
interface Registered {
  readonly street: string
  readonly several: ReadonlyArray<Unit>
}

/** A street as compared: entities decoded, spaces collapsed, any case. */
const sameStreet = (street: string): string => decodeEntities(street).replace(/\s+/g, " ").trim().toLowerCase()

/** Not found at Circulus: callers turn it into `AddressNotFound`. */
const missing = Option.none<Entered>()

/**
 * Puts the key's address in the session and confirms it. None when Circulus
 * does not know it, or does not know that letter or addition.
 */
export const enter = (session: Session, key: Key): Effect.Effect<Option.Option<Entered>, UpstreamError> =>
  Effect.gen(function*() {
    // None: not found. Some: the street Circulus gave (one unit), or the units to choose from.
    const registered = yield* RegisterResponse.match(yield* session.register(key.postCode, key.houseNumber), {
      // Only Circulus's own "unknown address" wording means not found; any other refusal is an error.
      Refused: (refused): Effect.Effect<Option.Option<Registered>, UpstreamDecodeError> =>
        refused.flashMessage.trim() === UNKNOWN_ADDRESS_MESSAGE
          ? Effect.succeed(Option.none())
          : Effect.fail(new UpstreamDecodeError({ operation: "register", issue: "an unexpected refusal" })),
      One: (one) => Effect.succeed(Option.some({ street: one.customData.street, several: [] })),
      Several: (several) => Effect.succeed(Option.some({ street: "", several: several.customData.addresses }))
    })
    if (Option.isNone(registered)) return missing
    const several = registered.value.several
    const street = yield* Arr.isReadonlyArrayNonEmpty(several)
      ? Effect.gen(function*() {
        const read = Arr.map(several, (unit) => ({ unit, written: readWritten(unit.address, key) }))
        const unreadable = Arr.filter(read, (r) => Option.isNone(r.written))
        // Every unit is written for this number and postcode, or the list is not what the SDK knows.
        if (!Arr.every(unreadable, (r) => isForNumber(r.unit.address, key))) {
          return yield* new UpstreamDecodeError({ operation: "register", issue: "a unit not in the expected form" })
        }
        const chosen = Arr.filter(read, (r) => Option.exists(r.written, (w) => w.suffix === key.suffix))
        // A unit with more than a letter and addition after the number can't be the one asked for,
        // so the others are still chosen from. But with no match, the asked unit may be that one:
        // never "not found" then.
        if (chosen.length === 0 && Arr.isReadonlyArrayNonEmpty(unreadable)) {
          return yield* new UpstreamDecodeError({ operation: "register", issue: "a unit not in the expected form" })
        }
        if (chosen.length !== 1 || chosen[0] === undefined) return Option.none<string>()
        yield* session.select(chosen[0].unit.authenticationUrl)
        return Option.map(chosen[0].written, (w) => w.street)
      })
      : Effect.succeed(Option.some(registered.value.street))
    if (Option.isNone(street)) return missing
    const page = yield* Option.match(readPage(yield* session.page), {
      onNone: () => Effect.fail(notConfirmed("the page names no address or municipality")),
      onSome: Effect.succeed
    })
    const written = readWritten(page.heading, key)
    if (Option.isNone(written)) return yield* notConfirmed("the page names another number or postcode")
    // Only a street part ending in a number can hide another reading ("Teststraat 1 2": number 1,
    // addition 2, or number 2 on "Teststraat 1"). Then it must be the street Circulus gave; otherwise
    // the names may differ in writing (Circulus's page and its register answer do not always agree).
    if (/ \d+$/.test(written.value.street) && sameStreet(written.value.street) !== sameStreet(street.value)) {
      return yield* notConfirmed(
        Arr.isReadonlyArrayNonEmpty(several) ? "the page names another street than the unit" : "the page names another street than registering"
      )
    }
    if (written.value.suffix !== key.suffix) {
      // One unit at this number, without the letter or addition asked for: not that address.
      // After choosing a unit, the page must name it: anything else is a session that did not hold.
      return Arr.isReadonlyArrayNonEmpty(several) ? yield* notConfirmed("the page names another unit") : missing
    }
    return Option.some({ written: written.value, municipalityId: page.municipalityId })
  })

export type FindAddressesError = AddressNotFound | UpstreamError

/** An address Circulus knows, and Circulus's number for the municipality it puts it in. */
export interface Found {
  readonly address: Address.Address
  readonly circulusMunicipalityId: number
}

/**
 * The address the query names, as Circulus knows it. Not known, or not with
 * that letter or addition, is {@link AddressNotFound}; an answer about another
 * address is unreadable, never a substitute.
 */
export const findAddresses = (sessions: Sessions) =>
  Effect.fn("Circulus.findAddresses")(function*(
    query: Address.AddressQuery
  ): Effect.fn.Return<Found, FindAddressesError> {
    const key = keyOf(query)
    const found = yield* Effect.flatMap(sessions, (session) => enter(session, key))
    if (Option.isNone(found)) return yield* Collector.notFoundFor(query)
    const entered = found.value
    return {
      circulusMunicipalityId: entered.municipalityId,
      address: {
        id: idOf(key),
        street: entered.written.street,
        houseNumber: query.houseNumber,
        houseLetter: query.houseLetter ?? null,
        addition: query.addition ?? null,
        postCode: query.postCode,
        city: entered.written.city
      }
    }
  })
