/**
 * The address lookup, over the calendar route: Kliko Groep has no separate
 * check, so its calendar answer is the check.
 *
 * The route takes a postcode and a house number only, and Kliko Groep keys its
 * calendar that way: the residents' portal models a letter and addition
 * (`streetNumberAddition`) but builds its own calendar link from the postcode
 * and number alone, and a lettered number written into the route got exactly
 * its bare number's days (1 of 1 homes, Oude IJsselstreek, December 2026). So
 * Kliko Groep cannot tell the units under one number apart, and the SDK never
 * answers a unit with its bare number's days:
 *
 * - The address is checked against the national register (the BAG, through
 *   the `AddressRegister`), asked by postcode alone, and must be listed
 *   exactly: the same number, letter and addition, none dropped or added.
 *   Anything else is `AddressNotFound`, and the portal is not asked.
 * - A unit with a letter or addition is `AddressNotFound` without asking the
 *   portal. Where a served municipality lists some addresses only
 *   (`unlisted`), the collector turns that into `NotListed`, with the
 *   municipality's reasons (see `Client.ts`).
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

export type FindAddressesError = AddressNotFound | LocatorUnavailable | UpstreamError

/** The address the query names, if the register lists exactly that address, it has no letter or addition, and the portal knows it. */
export const findAddresses = (portal: Portal, request: Requester, answers: Answers, register: AddressRegister.Interface) =>
  Effect.fn("KlikoGroep.findAddresses")(function*(query: Address.AddressQuery): Effect.fn.Return<Address.Address, FindAddressesError> {
    const listed = yield* register.addresses(query.postCode)
    const found = yield* Option.match(AddressRegister.exactMatch(listed, query), {
      onNone: () => Effect.fail(Collector.notFoundFor(query)),
      onSome: Effect.succeed
    })
    // Kliko Groep keys its calendar by number: a unit would get its bare number's days.
    if (found.houseLetter !== "" || found.addition !== "") return yield* Collector.notFoundFor(query)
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
