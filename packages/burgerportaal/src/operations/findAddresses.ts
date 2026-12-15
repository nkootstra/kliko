/**
 * The address lookup. BurgerPortaal lists every unit under a postcode and
 * house number, each with its letter or addition in one field (`addition`:
 * `""`, `"A"`, `"12"`). The SDK accepts only the row that is exactly the unit
 * asked for: the same postcode and number, and an `addition` equal to the
 * letter and addition typed, together (case, spaces and hyphens ignored:
 * `A-2`, `A2` and `a 2` are one unit). No row, or more than one, is
 * `AddressNotFound`: never the bare number for a unit, never a unit for the
 * bare number, and never the last row of the list (the owner's condition, see
 * `VERIFICATION.md`).
 *
 * The row also names the street, the town and the municipality (its CBS
 * code); the collector checks that the municipality is one it serves.
 */
import { type Address, AddressKey, type AddressNotFound, Collector, type InvalidParameters } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import type { BurgerportaalError } from "../errors.ts"
import type { AddressRow } from "../schemas/Wire.ts"
import type { Requester } from "./request.ts"

/** An address id: postcode, number, letter and addition, `0000ZZ:4:A:2`. The SDK builds them and accepts only those. */
const Id = AddressKey.make(
  ["postCode", "houseNumber", "houseLetter", "addition"],
  {
    postCode: /\d{4}[A-Z]{2}/,
    houseNumber: /[1-9]\d{0,4}/,
    houseLetter: /[A-Z]?/,
    addition: /[A-Z0-9]{0,4}/
  },
  "not a BurgerPortaal address id"
)

export interface Key {
  readonly postCode: string
  readonly houseNumber: string
  readonly houseLetter: string
  readonly addition: string
}

export const idOf = (key: Key): Address.AddressId => Id.encode(key)

/** The address an id names, refusing anything the SDK did not build. */
export const keyFromId = (id: string): Effect.Effect<Key, InvalidParameters> => Id.decode(id)

export const keyOf = (query: Address.AddressQuery): Key => ({
  postCode: query.postCode,
  houseNumber: query.houseNumber,
  houseLetter: query.houseLetter ?? "",
  addition: query.addition ?? ""
})

/** A letter and addition as one, the way they are compared: upper case, no spaces or hyphens. */
export const normalize = (text: string): string => text.replace(/[\s-]/g, "").toUpperCase()

/** The rows that are exactly the unit the key names. */
export const exactRows = (rows: ReadonlyArray<AddressRow>, key: Key): ReadonlyArray<AddressRow> => {
  const wanted = normalize(`${key.houseLetter}${key.addition}`)
  return Arr.filter(rows, (row) =>
    normalize(row.zipcode) === key.postCode &&
    String(row.housenumber) === key.houseNumber &&
    normalize(row.addition) === wanted)
}

/** The one row that is the unit, or none: no row, or several that can't be told apart. */
export const exactRow = (rows: ReadonlyArray<AddressRow>, key: Key): ReadonlyArray<AddressRow> => {
  const found = exactRows(rows, key)
  return found.length === 1 ? found : []
}

/** An address BurgerPortaal knows, with the municipality it places it in. */
export interface Found {
  readonly address: Address.Address
  /** The CBS code BurgerPortaal gives (`municipalityId`), e.g. `0344`. */
  readonly municipalityCode: string
}

export type FindAddressesError = AddressNotFound | BurgerportaalError

/** The address the query names, if the organisation lists exactly that unit; otherwise {@link AddressNotFound}. */
export const findAddresses = (request: Requester) =>
  Effect.fn("Burgerportaal.findAddresses")(
    function*(organisation: string, query: Address.AddressQuery): Effect.fn.Return<Found, FindAddressesError> {
      const key = keyOf(query)
      const rows = yield* request.units(organisation, key.postCode, key.houseNumber)
      const [row] = exactRow(rows, key)
      if (row === undefined) return yield* Collector.notFoundFor(query)
      return {
        address: {
          id: idOf(key),
          street: row.street.trim(),
          houseNumber: key.houseNumber,
          houseLetter: query.houseLetter ?? null,
          addition: query.addition ?? null,
          postCode: key.postCode,
          city: row.city.trim()
        },
        municipalityCode: row.municipalityId
      }
    }
  )
