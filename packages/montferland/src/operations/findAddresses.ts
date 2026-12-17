/**
 * The address lookup: the calendar endpoint itself. The API takes a postcode,
 * a number and one suffix, and answers with the address it matched (echoed
 * back) and its coming collections, or with its own "address not found" code.
 * It resolves addresses nationwide (outside Montferland with no collections),
 * so it says whether an address exists, never which municipality it is in:
 * routing is PDOK's.
 *
 * The suffix is the letter and the addition written together (`12A` is `A`,
 * `12A-2` is `A2`). In December 2026 the API answered a letter alone, upper or
 * lower case, and every unit with an addition as unknown, written bare or
 * with a dash (see `VERIFICATION.md`): those units are `AddressNotFound`. The
 * SDK accepts an answer only when the address it echoes is the one asked for:
 * the same postcode, number and suffix, none dropped or added. Anything else
 * (another unit, the bare number) is `AddressNotFound`, never another unit's
 * calendar.
 */
import { type Address, AddressKey, type AddressNotFound, Collector, type InvalidParameters } from "@kliko/core"
import * as Effect from "effect/Effect"
import type { MontferlandError } from "../errors.ts"
import type { RawAddress } from "../schemas/Wire.ts"
import { Answer, type Key, type Requester } from "./request.ts"

/** An address id: postcode, number, letter and addition, `0000ZZ:4:A:2`. The SDK builds them and accepts only those. */
const Id = AddressKey.make(
  ["postCode", "houseNumber", "houseLetter", "addition"],
  { postCode: /\d{4}[A-Z]{2}/, houseNumber: /[1-9]\d{0,4}/, houseLetter: /[A-Z]?/, addition: /[A-Z0-9]{0,4}/ },
  "not a Montferland address id"
)

/** The unit an id names. */
export interface Unit {
  readonly postCode: string
  readonly houseNumber: string
  readonly houseLetter: string
  readonly addition: string
}

export const idOf = (unit: Unit): Address.AddressId => Id.encode(unit)

/** The unit an id names, refusing anything the SDK did not build. */
export const unitFromId = (id: string): Effect.Effect<Unit, InvalidParameters> => Id.decode(id)

/** What the API is asked for a unit: its letter and addition as one suffix. */
export const keyOf = (unit: Unit): Key => ({
  postCode: unit.postCode,
  houseNumber: unit.houseNumber,
  suffix: `${unit.houseLetter}${unit.addition}`
})

const normal = (text: string | null): string => (text ?? "").replace(/[\s-]+/g, "").toUpperCase()

/** Whether the address the API echoes is exactly the one asked for. */
export const isSame = (key: Key, echoed: RawAddress): boolean =>
  normal(echoed.postalCode) === key.postCode &&
  echoed.houseNumber.trim() === key.houseNumber &&
  normal(echoed.houseNumberSuffix) === key.suffix

export type FindAddressesError = AddressNotFound | MontferlandError

/** The address the query names, if the API knows exactly that unit. */
export const findAddresses = (request: Requester) =>
  Effect.fn("Montferland.findAddresses")(function*(query: Address.AddressQuery): Effect.fn.Return<Address.Address, FindAddressesError> {
    const unit: Unit = {
      postCode: query.postCode,
      houseNumber: query.houseNumber,
      houseLetter: (query.houseLetter ?? "").toUpperCase(),
      addition: (query.addition ?? "").toUpperCase()
    }
    const key = keyOf(unit)
    const answered = yield* request("address", key)
    return yield* Answer.$match(answered, {
      Unknown: () => Effect.fail(Collector.notFoundFor(query)),
      Known: ({ address }) =>
        isSame(key, address)
          ? Effect.succeed<Address.Address>({
            id: idOf(unit),
            street: (address.street ?? "").trim(),
            houseNumber: unit.houseNumber,
            houseLetter: unit.houseLetter === "" ? null : unit.houseLetter,
            addition: unit.addition === "" ? null : unit.addition,
            postCode: query.postCode,
            city: (address.city ?? "").trim()
          })
          : Effect.fail(Collector.notFoundFor(query))
    })
  })
