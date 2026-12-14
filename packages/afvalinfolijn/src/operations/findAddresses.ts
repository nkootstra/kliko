/**
 * The address lookup, over command 1 (`adr_postcode`, `adr_huisnr`).
 *
 * The apps call it "log in", but it takes no password: it is choosing an
 * address. The house number goes with the letter and addition in one field,
 * separated by spaces (`12`, `12 A`, `12 A 2`), as the apps send it. Asked
 * that way, the API answers with that unit or nothing; asked for the bare
 * number it answers with the bare number's row only, never its units.
 *
 * The SDK still never trusts a row it did not ask for: it accepts only a row
 * whose postcode, number, letter and addition each equal the query (spaces
 * and dashes ignored, letters in capitals). Anything else, including the
 * bare number when a unit was asked for, is {@link AddressNotFound}: another
 * household's calendar is never shown. The API cannot list a postcode, so
 * there is no unit to offer instead.
 *
 * The answer names the street and town, which the address keeps; and GSD's
 * municipality and address ids, which become the address id
 * (`municipality:address`) and are never logged.
 */
import { Address, type AddressNotFound, Collector, InvalidParameters } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import { type AddressRow, AddressesAnswer, Command } from "../schemas/Wire.ts"
import { decode, type Requester } from "./request.ts"

/** What the SDK found: the address, and GSD's municipality it belongs to (Bergen (L) 42, Oosterhout 57). */
export interface Found {
  readonly address: Address.Address
  readonly municipalityId: number
}

/** GSD's ids for an address. Never logged. */
export interface Key {
  readonly municipalityId: number
  readonly addressId: number
}

/** An address id: GSD's municipality and address ids, `42:1234567`. The SDK builds them and accepts only those. */
const ID = /^([1-9]\d{0,5}):([1-9]\d{0,14})$/

export const idOf = (key: Key): Address.AddressId => Address.AddressId.make(`${key.municipalityId}:${key.addressId}`)

/** The ids an address id names, refusing anything the SDK did not build. */
export const keyFromId = (id: string): Effect.Effect<Key, InvalidParameters> => {
  const match = ID.exec(id)
  return match === null
    ? Effect.fail(new InvalidParameters({ message: "not an Afvalinfolijn address id" }))
    : Effect.succeed({ municipalityId: Number(match[1]), addressId: Number(match[2]) })
}

/** The house number field as the apps send it: the number, then the letter and the addition, each after a space. */
export const houseNumberField = (query: Address.AddressQuery): string =>
  Arr.join(Arr.filter([query.houseNumber, query.houseLetter ?? "", query.addition ?? ""], (part) => part !== ""), " ")

/** A text as compared: no spaces or dashes, letters in capitals. */
const squash = (text: string | null): string => (text ?? "").replace(/[\s-]/g, "").toUpperCase()

/** Whether a row is exactly the address asked for: postcode, number, letter and addition, each. */
export const isExactly = (query: Address.AddressQuery) => (row: AddressRow): boolean =>
  squash(row.adr_postcode) === query.postCode &&
  squash(String(row.adr_huisnummer)) === query.houseNumber &&
  squash(row.adr_huisletter) === (query.houseLetter ?? "") &&
  squash(row.adr_toevoeging) === (query.addition ?? "")

export type FindAddressesError = AddressNotFound | UpstreamError

/**
 * The address the query names, if Afvalinfolijn knows exactly that one. Not
 * known, or known only with another letter or addition, is
 * {@link AddressNotFound}. Two different rows that both match exactly are an
 * answer the SDK cannot read, never a guess between them.
 */
export const findAddresses = (request: Requester) =>
  Effect.fn("Afvalinfolijn.findAddresses")(function*(query: Address.AddressQuery): Effect.fn.Return<Found, FindAddressesError> {
    const answered = yield* request("address", Command.addresses, { adr_postcode: query.postCode, adr_huisnr: houseNumberField(query) }).pipe(
      Effect.flatMap(decode(AddressesAnswer, "address"))
    )
    const exact = Arr.dedupeWith(Arr.filter(answered.adressen, isExactly(query)), (a: AddressRow, b: AddressRow) => a.adm_id === b.adm_id && a.adr_id === b.adr_id)
    const [row, ...others] = exact
    if (row === undefined) return yield* Collector.notFoundFor(query)
    if (others.length > 0) return yield* new UpstreamDecodeError({ operation: "address", issue: "two addresses match exactly" })
    return {
      address: {
        id: idOf({ municipalityId: row.adm_id, addressId: row.adr_id }),
        street: (row.adr_straat ?? "").trim(),
        houseNumber: query.houseNumber,
        houseLetter: query.houseLetter ?? null,
        addition: query.addition ?? null,
        postCode: query.postCode,
        city: (row.adr_plaats ?? "").trim()
      },
      municipalityId: row.adm_id
    }
  })
