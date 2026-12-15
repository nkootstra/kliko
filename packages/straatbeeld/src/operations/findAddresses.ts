/**
 * The address lookup. Straatbeeld's calendar endpoint is no address check: it
 * keeps one route per postcode, and answers any house number under a postcode
 * it knows, a made-up one included, with that postcode's calendar. Its
 * `house_letter` field is only echoed back: a unit with a letter or addition
 * gets exactly the bare number's answer, a letter that does not exist too
 * (December 2026, Drimmelen: 39 of 39 other numbers in a sampled postcode and
 * 20 of 20 made-up numbers got the same days; see `VERIFICATION.md`).
 *
 * So the SDK checks the address against the national register (the BAG,
 * through the `AddressRegister`), asked by postcode alone, and accepts
 * exactly the unit asked for: the same number, letter and addition, none
 * dropped or added. The register also names the street and town.
 *
 * Straatbeeld cannot express a letter or addition, so a unit that has one is
 * `AddressNotFound`, never the bare number's calendar: Kliko cannot show that
 * the answer is the unit's own. The person can ask for the bare number
 * themselves. The owner's decision (December 2026); see `VERIFICATION.md`.
 *
 * A plain address the register lists is then asked of Straatbeeld once: a
 * postcode Straatbeeld has no calendar for (its 422 "no data" answer) is
 * `AddressNotFound` too, never "no pickups".
 */
import { type Address, AddressKey, AddressRegister, type AddressNotFound, Collector, type InvalidParameters, type LocatorUnavailable } from "@kliko/core"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import type { UpstreamError } from "../errors.ts"
import { Answer, type Key, type Requester } from "./request.ts"

/** An address id: postcode and number, `0000ZZ:4`. The SDK builds them and accepts only those. */
const Id = AddressKey.make(["postCode", "houseNumber"], { postCode: /\d{4}[A-Z]{2}/, houseNumber: /[1-9]\d{0,4}/ }, "not a Straatbeeld address id")

export const idOf = (key: Key): Address.AddressId => Id.encode(key)

/** The address an id names, refusing anything the SDK did not build. */
export const keyFromId = (id: string): Effect.Effect<Key, InvalidParameters> => Id.decode(id)

export type FindAddressesError = AddressNotFound | LocatorUnavailable | UpstreamError

/** The address the query names, if the national register lists exactly that unit, it has no letter or addition, and Straatbeeld has a calendar for it. */
export const findAddresses = (request: Requester, register: AddressRegister.Interface) =>
  Effect.fn("Straatbeeld.findAddresses")(function*(query: Address.AddressQuery): Effect.fn.Return<Address.Address, FindAddressesError> {
    const listed = yield* register.addresses(query.postCode)
    const found = yield* Option.match(AddressRegister.exactMatch(listed, query), {
      onNone: () => Effect.fail(Collector.notFoundFor(query)),
      onSome: Effect.succeed
    })
    // Straatbeeld can't tell a unit from its bare number: never answer for one with the other's calendar.
    if (found.houseLetter !== "" || found.addition !== "") return yield* Collector.notFoundFor(query)
    const key: Key = { postCode: query.postCode, houseNumber: found.houseNumber }
    const answered = yield* request("address", key)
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
