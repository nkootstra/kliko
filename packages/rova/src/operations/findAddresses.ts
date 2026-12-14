/**
 * `GET /api/address?postalCode=&housenumber=&addition=`: the address lookup.
 *
 * ROVA knows a unit by its postcode, number and one `addition` that holds the
 * house letter and the addition together, in capitals (`A`, `A2`). It answers
 * 404 `adres_niet_gevonden` for anything it does not know, including a
 * made-up addition at a real number, so the SDK asks for exactly what the
 * person typed and never drops a letter or addition to find a calendar.
 *
 * The answer must name the address asked for. It comes with ROVA's number
 * for the municipality ROVA puts it in; the collector accepts it only if the
 * registry serves that municipality (see `Client.ts`).
 */
import { Address, type AddressNotFound, Collector, InvalidParameters } from "@kliko/core"
import * as Effect from "effect/Effect"
import { type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import { AddressResponse } from "../schemas/Wire.ts"
import { Answer, decode, jsonOf, type Requester } from "./request.ts"

/** The letter and addition as ROVA takes them: `A`, `2`, `A2`. Already upper-case. */
export const additionOf = (query: Address.AddressQuery): string => `${query.houseLetter ?? ""}${query.addition ?? ""}`

/** The query parameters of `/api/address` for a query. */
export const addressParams = (query: Address.AddressQuery): Record<string, string> => ({
  postalCode: query.postCode,
  housenumber: query.houseNumber,
  addition: additionOf(query)
})

/** An address id: postcode, number and ROVA's addition, `0000ZZ:1:A2`. The SDK builds them and accepts only those. */
const ID = /^(\d{4}[A-Z]{2}):([1-9]\d{0,4}):([A-Z0-9]{0,5})$/

export interface Key {
  readonly postCode: string
  readonly houseNumber: string
  readonly addition: string
}

export const idOf = (key: Key): Address.AddressId => Address.AddressId.make(`${key.postCode}:${key.houseNumber}:${key.addition}`)

/** The address an id names, refusing anything the SDK did not build. */
export const keyFromId = (id: string): Effect.Effect<Key, InvalidParameters> => {
  const match = ID.exec(id)
  return match === null
    ? Effect.fail(new InvalidParameters({ message: "not a ROVA address id" }))
    : Effect.succeed({ postCode: match[1] ?? "", houseNumber: match[2] ?? "", addition: match[3] ?? "" })
}

/** A town in capitals in title case: `ZWOLLE` → `Zwolle`, `NIEUWLEUSEN` → `Nieuwleusen`. */
export const townCase = (town: string): string =>
  town === town.toUpperCase()
    ? town.toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (_, sep: string, letter: string) => sep + letter.toUpperCase())
    : town

/** Whether ROVA's answer is the address asked for. */
const names = (found: AddressResponse, key: Key): boolean =>
  found.postalCodeFull.replace(/\s+/g, "").toUpperCase() === key.postCode &&
  String(found.houseNumber) === key.houseNumber &&
  (found.addition ?? "").toUpperCase() === key.addition

export type FindAddressesError = AddressNotFound | UpstreamError

/** An address ROVA knows, and ROVA's number for the municipality it puts it in. */
export interface Found {
  readonly address: Address.Address
  readonly rovaMunicipalityId: number
}

/**
 * The address the query names, as ROVA knows it. Not known is
 * {@link AddressNotFound}; an answer about another address is unreadable,
 * never a substitute.
 */
export const findAddresses = (request: Requester) =>
  Effect.fn("Rova.findAddresses")(function*(
    query: Address.AddressQuery
  ): Effect.fn.Return<Found, FindAddressesError> {
    const answer = yield* request("address", "/api/address", addressParams(query))
    if (Answer.$is("Unknown")(answer)) return yield* Collector.notFoundFor(query)
    const body = yield* Effect.catchTag(jsonOf("address")(answer), "UnknownAddress", () => Collector.notFoundFor(query))
    const found = yield* decode(AddressResponse, "address")(body)
    const key = { postCode: query.postCode, houseNumber: query.houseNumber, addition: additionOf(query) }
    if (!names(found, key)) {
      return yield* new UpstreamDecodeError({ operation: "address", issue: "the answer names another address" })
    }
    return {
      rovaMunicipalityId: found.municipalityId,
      address: {
      id: idOf(key),
      street: found.street,
      houseNumber: query.houseNumber,
      houseLetter: query.houseLetter ?? null,
      addition: query.addition ?? null,
      postCode: query.postCode,
      city: townCase(found.city)
      }
    }
  })

/**
 * Whether ROVA still knows an address. Used when
 * every calendar year came back empty, which ROVA also answers for addresses
 * it does not know.
 */
export const stillKnown = (request: Requester): (key: Key) => Effect.Effect<boolean, UpstreamError> =>
  Effect.fn("Rova.stillKnown")(function*(key: Key): Effect.fn.Return<boolean, UpstreamError> {
    const answered = yield* request("address", "/api/address", {
      postalCode: key.postCode,
      housenumber: key.houseNumber,
      addition: key.addition
    })
    return Answer.$is("Json")(answered)
  })
