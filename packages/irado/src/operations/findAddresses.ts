/**
 * The address lookup, over the pickups endpoint: Irado has no separate check
 * that answers with less, so its calendar answer is the check.
 *
 * Irado's register is its own, not the national one: many units that have an
 * addition in the national register are unknown to Irado in every spelling,
 * and so are they on Irado's own website. Irado matches the extension exactly
 * (letter and addition together, case and separators ignored: `A-2`, `A2`
 * and `a 2` are one unit), and a bare number never answers for a unit or a
 * unit for its bare number. So the SDK asks for exactly what the person typed,
 * never drops a letter or addition to find a calendar, and an address Irado
 * does not know is `AddressNotFound`.
 *
 * Irado's answer writes the address as one line of text; the SDK does not try
 * to split it into a street and a town. The address Kliko returns has a blank
 * street and town (never one made up), and the municipality is the one PDOK
 * gave the `Calendar`, which routes only addresses in a municipality the
 * collector serves.
 */
import { Address, AddressKey, type AddressNotFound, Collector, type InvalidParameters } from "@kliko/core"
import * as Effect from "effect/Effect"
import type { UpstreamError } from "../errors.ts"
import type { Answers } from "./answers.ts"
import { Answer, type Key, type Requester } from "./request.ts"

/** The letter and addition as Irado's form spells them: `A`, `2`, `A-2`. Already upper-case. */
export const extensionOf = (query: { readonly houseLetter?: string; readonly addition?: string }): string =>
  query.houseLetter !== undefined && query.addition !== undefined
    ? `${query.houseLetter}-${query.addition}`
    : `${query.houseLetter ?? ""}${query.addition ?? ""}`

/** An address id: postcode, number and Irado's extension, `0000ZZ:1:A-2`. The SDK builds them and accepts only those. */
const Id = AddressKey.make(
  ["postCode", "houseNumber", "extension"],
  {
    postCode: /\d{4}[A-Z]{2}/,
    houseNumber: /[1-9]\d{0,4}/,
    extension: /[A-Z0-9]{0,4}|[A-Z]-[A-Z0-9]{1,4}/
  },
  "not an Irado address id"
)

export const idOf = (key: Key): Address.AddressId => Id.encode(key)

/** The address an id names, refusing anything the SDK did not build. */
export const keyFromId = (id: string): Effect.Effect<Key, InvalidParameters> => Id.decode(id)

export type FindAddressesError = AddressNotFound | UpstreamError

/** The address the query names, if Irado knows it; otherwise {@link AddressNotFound}. */
export const findAddresses = (request: Requester, answers: Answers) =>
  Effect.fn("Irado.findAddresses")(function*(query: Address.AddressQuery): Effect.fn.Return<Address.Address, FindAddressesError> {
    const key = { postCode: query.postCode, houseNumber: query.houseNumber, extension: extensionOf(query) }
    const answered = yield* request("address", key)
    // The calendar that follows asks for the same URL: it reads this answer instead of asking again.
    yield* answers.keep(key, answered)
    return yield* Answer.$match(answered, {
      Unknown: () => Effect.fail(Collector.notFoundFor(query)),
      Known: () =>
        Effect.succeed<Address.Address>({
          id: idOf(key),
          // Irado's one line of text is not split up: blank, never invented (see the module comment).
          street: "",
          houseNumber: query.houseNumber,
          houseLetter: query.houseLetter ?? null,
          addition: query.addition ?? null,
          postCode: query.postCode,
          city: ""
        })
    })
  })
