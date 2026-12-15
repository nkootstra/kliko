/**
 * The address lookup.
 *
 * A calendar file proves nothing: Borsele's site answers an unknown address,
 * a made-up letter and an unpublished year alike with an empty calendar. So
 * the SDK asks the municipality's result page instead, which does tell: a 200
 * that links the address's calendar files, or a redirect for an address it
 * does not know (letters included: `12Z` is refused when only `12` exists).
 *
 * Before that, the national register (the BAG, through the
 * `AddressRegister`, asked by postcode alone) must list exactly the unit
 * asked for: the same number, letter and addition, none dropped or added. It
 * also gives the street and town, which the result page does not name. An
 * address with an addition is "not found" without asking anyone: the site's
 * form takes a number and letter only, and refused every addition tried
 * (December 2026; the owner's decision, see `VERIFICATION.md`).
 */
import { Address, AddressKey, AddressRegister, type AddressNotFound, Collector, type InvalidParameters, type LocatorUnavailable } from "@kliko/core"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import type { UpstreamError } from "../errors.ts"
import type { Key } from "../schemas/Page.ts"
import type { Requester } from "./request.ts"

/** An address id: postcode, number and letter, `0000ZZ:4:A`. The SDK builds them and accepts only those. */
const Id = AddressKey.make(
  ["postCode", "houseNumber", "houseLetter"],
  { postCode: /\d{4}[A-Z]{2}/, houseNumber: /[1-9]\d{0,4}/, houseLetter: /[A-Z]?/ },
  "not an iCalendar address id"
)

export const idOf = (key: Key): Address.AddressId => Id.encode(key)

/** The address an id names, refusing anything the SDK did not build. */
export const keyFromId = (id: string): Effect.Effect<Key, InvalidParameters> => Id.decode(id)

export type FindAddressesError = AddressNotFound | LocatorUnavailable | UpstreamError

/** The address the query names, if the register lists exactly that unit and the municipality's result page knows it. */
export const findAddresses = (request: Requester, register: AddressRegister.Interface) =>
  Effect.fn("ICalendar.findAddresses")(function*(query: Address.AddressQuery): Effect.fn.Return<Address.Address, FindAddressesError> {
    if (query.addition !== undefined) return yield* Collector.notFoundFor(query)
    const listed = yield* register.addresses(query.postCode)
    const found = yield* Option.match(AddressRegister.exactMatch(listed, query), {
      onNone: () => Effect.fail(Collector.notFoundFor(query)),
      onSome: Effect.succeed
    })
    const key: Key = { postCode: query.postCode, houseNumber: found.houseNumber, houseLetter: found.houseLetter }
    const page = yield* request.page("address", key)
    if (!page.known) return yield* Collector.notFoundFor(query)
    return {
      id: idOf(key),
      street: found.street,
      houseNumber: found.houseNumber,
      houseLetter: found.houseLetter === "" ? null : found.houseLetter,
      addition: null,
      postCode: query.postCode,
      city: found.city
    }
  })
