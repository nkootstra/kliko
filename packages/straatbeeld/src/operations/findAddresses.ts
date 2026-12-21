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
 * dropped or added. Anything the register does not list exactly is
 * `AddressNotFound`. The register also names the street and town.
 *
 * A unit the register confirms gets its postcode's calendar, which is what
 * Straatbeeld's own calendar page shows it: the collector plans by postcode.
 * The owner's decision (15 December 2026); see `VERIFICATION.md`. The unit
 * keeps its own id, so it is never cached as, or confused with, its bare
 * number.
 *
 * Straatbeeld is then asked once, by postcode and number: a postcode it has
 * no calendar for (its 422 "no data" answer) is `AddressNotFound` too, never
 * "no pickups".
 */
import { type Address, AddressKey, AddressRegister, type AddressNotFound, Collector, type InvalidParameters, type LocatorUnavailable } from "@kliko/core"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import type { UpstreamError } from "../errors.ts"
import { Answer, type Key, type Requester } from "./request.ts"

/** An address id: postcode, number, letter and addition, `0000ZZ:4:A:2`. The SDK builds them and accepts only those. */
const Id = AddressKey.make(
  ["postCode", "houseNumber", "houseLetter", "addition"],
  { postCode: /\d{4}[A-Z]{2}/, houseNumber: /[1-9]\d{0,4}/, houseLetter: /[A-Z]?/, addition: /[A-Z0-9]{0,4}/ },
  "not a Straatbeeld address id"
)

/** The unit an id names. Straatbeeld is asked by its postcode and number only. */
export interface Unit extends Key {
  readonly houseLetter: string
  readonly addition: string
}

export const idOf = (unit: Unit): Address.AddressId => Id.encode(unit)

/** The address an id names, refusing anything the SDK did not build. */
export const keyFromId = (id: string): Effect.Effect<Unit, InvalidParameters> => Id.decode(id)

export type FindAddressesError = AddressNotFound | LocatorUnavailable | UpstreamError

/** The address the query names, if the national register lists exactly that unit and Straatbeeld has a calendar for its postcode. */
export const findAddresses = (request: Requester, register: AddressRegister.Interface) =>
  Effect.fn("Straatbeeld.findAddresses")(function*(query: Address.AddressQuery): Effect.fn.Return<Address.Address, FindAddressesError> {
    const listed = yield* register.addresses(query.postCode)
    const found = yield* Option.match(AddressRegister.exactMatch(listed, query), {
      onNone: () => Effect.fail(Collector.notFoundFor(query)),
      onSome: Effect.succeed
    })
    const unit: Unit = { postCode: query.postCode, houseNumber: found.houseNumber, houseLetter: found.houseLetter, addition: found.addition }
    const answered = yield* request("address", { postCode: unit.postCode, houseNumber: unit.houseNumber })
    return yield* Answer.$match(answered, {
      Unknown: () => Effect.fail(Collector.notFoundFor(query)),
      Known: () =>
        Effect.succeed<Address.Address>({
          id: idOf(unit),
          street: found.street,
          houseNumber: found.houseNumber,
          houseLetter: found.houseLetter === "" ? null : found.houseLetter,
          addition: found.addition === "" ? null : found.addition,
          postCode: query.postCode,
          city: found.city
        })
    })
  })
