/**
 * The address lookup, over the calendar route: Kliko Groep has no separate
 * check, so its calendar answer is the check.
 *
 * The route takes a postcode and one house-number segment, and Kliko Groep
 * keys its calendar that way: the residents' portal models a letter and
 * addition (`streetNumberAddition`) but builds its own calendar link from the
 * postcode and number alone. How the route reads a letter or addition written
 * into the number segment is undocumented and not consistent with the bare
 * number (December 2026: a lettered number was sometimes known where its bare
 * number was not, and a number with its addition after a dash sometimes had
 * other days than the bare number; see `VERIFICATION.md`). So the SDK never
 * asks for a unit, and never answers one with its bare number's days:
 *
 * - A unit with a letter or addition is `AddressNotFound` without asking the
 *   portal or the register. Where a served municipality is `unlisted` (the
 *   owner's decision of 20 December 2026), the collector checks the unit
 *   against the register and turns that into `NotListed` with its unit reason
 *   (see `Client.ts`).
 * - A plain address is checked against the national register (the BAG,
 *   through the `AddressRegister`), asked by postcode alone, and must be
 *   listed exactly: the same number, none dropped or added. Anything else is
 *   `AddressNotFound`, and the portal is not asked.
 * - A plain address is asked once, by postcode and number: Kliko Groep's
 *   "unknown address" answer is `AddressNotFound`, never "no pickups".
 *
 * The register also names the street and town.
 */
import { type Address, AddressKey, AddressRegister, type AddressNotFound, Collector, type InvalidParameters, type LocatorUnavailable } from "@kliko/core"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import type { UpstreamError } from "../errors.ts"
import type { Portal } from "../Registry.ts"
import type { Answers } from "./answers.ts"
import { Answer, type Key, type Requester } from "./request.ts"

/** An address id: postcode and number, `0000ZZ:4`. Only plain addresses get one. The SDK builds them and accepts only those. */
const Id = AddressKey.make(
  ["postCode", "houseNumber"],
  { postCode: /\d{4}[A-Z]{2}/, houseNumber: /[1-9]\d{0,4}/ },
  "not a Kliko Groep address id"
)

export const idOf = (key: Key): Address.AddressId => Id.encode(key)

/** The address an id names, refusing anything the SDK did not build. */
export const keyFromId = (id: string): Effect.Effect<Key, InvalidParameters> => Id.decode(id)

/** Whether the query names a unit: a house number with a letter or an addition. */
export const isUnit = (query: Address.AddressQuery): boolean =>
  (query.houseLetter !== undefined && query.houseLetter !== "") || (query.addition !== undefined && query.addition !== "")

export type FindAddressesError = AddressNotFound | LocatorUnavailable | UpstreamError

/** The address the query names, if the register lists exactly that address, it has no letter or addition, and the portal knows it. */
export const findAddresses = (portal: Portal, request: Requester, answers: Answers, register: AddressRegister.Interface) =>
  Effect.fn("KlikoGroep.findAddresses")(function*(query: Address.AddressQuery): Effect.fn.Return<Address.Address, FindAddressesError> {
    // Kliko Groep keys its calendar by number and reads a letter or addition in an undocumented way.
    if (isUnit(query)) return yield* Collector.notFoundFor(query)
    const listed = yield* register.addresses(query.postCode)
    const found = yield* Option.match(AddressRegister.exactMatch(listed, query), {
      onNone: () => Effect.fail(Collector.notFoundFor(query)),
      onSome: Effect.succeed
    })
    const key: Key = { postCode: query.postCode, houseNumber: found.houseNumber }
    const answered = yield* request("address", key)
    // The calendar that follows asks for the same URL: it reads this answer instead of asking again.
    yield* answers.keep(portal.clientId, key, answered)
    return yield* Answer.$match(answered, {
      Unknown: () => Effect.fail(Collector.notFoundFor(query)),
      Known: () =>
        Effect.succeed<Address.Address>({
          id: idOf(key),
          street: found.street,
          houseNumber: found.houseNumber,
          houseLetter: null,
          addition: null,
          postCode: query.postCode,
          city: found.city
        })
    })
  })
