/**
 * The address lookup: Reinis's address form, and a check that the address it
 * chose is exactly the one asked for.
 *
 * Reinis's form takes a postcode, a number and one addition field (letter and
 * addition together, as its own page asks for them). It answers an address it
 * does not know, an addition it does not know, and an address outside its
 * region with a refusal; those are not found. But for a bare number it
 * sometimes chooses one of the number's units (seen live in December 2026).
 * So the SDK reads the address Reinis chose (the `scoop_address` cookie its
 * answer sets) and accepts it only when its postcode, number and addition are
 * the ones asked for. A chosen unit for a bare number, or a bare number for a
 * unit, is not found: the SDK never drops a letter or addition, and never
 * answers with another household's calendar. A different postcode or number
 * is not an answer about this address at all, so it is an upstream error.
 *
 * The address id is the postcode, number and addition (`0000ZZ:1:A2`), built
 * by the SDK. Reinis's own address id stays in the session and is never kept.
 */
import { Address, type AddressNotFound, Collector, InvalidParameters } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import { type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import { type Echo, NOT_FOUND_CODES } from "../schemas/Wire.ts"
import type { Key, Session, Sessions } from "./session.ts"

/** The letter and addition as one addition, in capitals, as Reinis's form takes it: `A`, `2`, `A2`. */
export const suffixOf = (query: { readonly houseLetter?: string; readonly addition?: string }): string =>
  `${query.houseLetter ?? ""}${query.addition ?? ""}`.toUpperCase()

/** An address id: postcode, number and addition, `0000ZZ:1:A2`. The SDK builds them and accepts only those. */
const ID = /^(\d{4}[A-Z]{2}):([1-9]\d{0,4}):([A-Z0-9]{0,5})$/

export const keyOf = (query: Address.AddressQuery): Key => ({
  postCode: query.postCode,
  houseNumber: query.houseNumber,
  suffix: suffixOf(query)
})

export const idOf = (key: Key): Address.AddressId => Address.AddressId.make(`${key.postCode}:${key.houseNumber}:${key.suffix}`)

/** The address an id names, refusing anything the SDK did not build. */
export const keyFromId = (id: string): Effect.Effect<Key, InvalidParameters> => {
  const match = ID.exec(id)
  return match === null
    ? Effect.fail(new InvalidParameters({ message: "not a Reinis address id" }))
    : Effect.succeed({ postCode: match[1] ?? "", houseNumber: match[2] ?? "", suffix: match[3] ?? "" })
}

/** A postcode or addition as compared: letters and digits only, in capitals. */
const compact = (value: string | null | undefined): string => (value ?? "").replace(/[^A-Za-z0-9]/g, "").toUpperCase()

/** The address Reinis chose for a key, and its id for Reinis, for this session only. */
export interface Entered {
  readonly echo: Echo
  readonly addressId: string
}

/**
 * Puts the key's address in the session and confirms Reinis chose exactly it.
 * None when Reinis does not know it, or not with that letter or addition.
 */
export const enter = (session: Session, key: Key): Effect.Effect<Option.Option<Entered>, UpstreamError> =>
  Effect.gen(function*() {
    const answer = yield* session.choose(key)
    const result = answer.result
    if (!result.ok) {
      return Arr.contains(NOT_FOUND_CODES, result.error)
        ? Option.none()
        // Only Reinis's own "not found" codes mean not found; any other refusal is an error.
        : yield* new UpstreamDecodeError({ operation: "choose", issue: "an unexpected refusal" })
    }
    if (Option.isNone(answer.echo)) return yield* new UpstreamDecodeError({ operation: "choose", issue: "no chosen address" })
    const echo = answer.echo.value
    if (compact(echo.postcode) !== key.postCode || echo.huisnummer.trim() !== key.houseNumber) {
      return yield* new UpstreamDecodeError({ operation: "choose", issue: "the chosen address has another postcode or number" })
    }
    // Another unit at the number (or the bare number for a unit): not the address asked for.
    if (compact(echo.toevoeging) !== key.suffix) return Option.none()
    return Option.some({ echo, addressId: result.data.addressId })
  })

export type FindAddressesError = AddressNotFound | UpstreamError

/** An address Reinis knows, and the municipality Reinis puts it in, as Reinis names it. */
export interface Found {
  readonly address: Address.Address
  readonly reinisMunicipality: string
}

/**
 * The address the query names, as Reinis knows it. Not known, or not with that
 * letter or addition, is {@link AddressNotFound}; an answer about another
 * address is unreadable, never a substitute.
 */
export const findAddresses = (sessions: Sessions) =>
  Effect.fn("Reinis.findAddresses")(function*(query: Address.AddressQuery): Effect.fn.Return<Found, FindAddressesError> {
    const key = keyOf(query)
    const found = yield* Effect.flatMap(sessions, (session) => enter(session, key))
    if (Option.isNone(found)) return yield* Collector.notFoundFor(query)
    const echo = found.value.echo
    return {
      reinisMunicipality: echo.gemeente,
      address: {
        id: idOf(key),
        street: echo.straat.trim(),
        houseNumber: query.houseNumber,
        houseLetter: query.houseLetter ?? null,
        addition: query.addition ?? null,
        postCode: query.postCode,
        city: echo.plaats.trim()
      }
    }
  })
