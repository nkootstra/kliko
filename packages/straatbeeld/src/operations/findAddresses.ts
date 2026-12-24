/**
 * The address lookup. Straatbeeld's calendar endpoint is no address check: it
 * answers any house number under a postcode it knows, a made-up one included
 * (December 2026, Drimmelen: 20 of 20 made-up numbers got a calendar; see
 * `VERIFICATION.md`).
 *
 * So the SDK checks the address against the national register (the BAG,
 * through the `AddressRegister`), asked by postcode alone, and accepts
 * exactly the unit asked for: the same number, letter and addition, none
 * dropped or added. Anything the register does not list exactly is
 * `AddressNotFound`, and Straatbeeld is asked nothing. The register also
 * names the street and town.
 *
 * Then Straatbeeld is asked (`answers.ts`): a bare number once, a unit with a
 * letter or addition twice, as its bare number and with its letter or
 * addition. A unit whose two answers differ is `UnitUnclear`, never one of
 * them. A postcode Straatbeeld has no calendar for (its 422 "no data" answer)
 * is `AddressNotFound`, never "no pickups". Each answer is kept for the
 * calendar that follows. The unit keeps its own id, so it is never cached as,
 * or confused with, its bare number.
 */
import { type Address, AddressKey, AddressRegister, type AddressNotFound, Collector, type InvalidParameters, type LocatorUnavailable } from "@kliko/core"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import type { UnitUnclear, UpstreamError } from "../errors.ts"
import { answerFor, type Answers, type Unit } from "./answers.ts"
import { Answer, type Requester } from "./request.ts"

/** An address id: postcode, number, letter and addition, `0000ZZ:4:A:2`. The SDK builds them and accepts only those. */
const Id = AddressKey.make(
  ["postCode", "houseNumber", "houseLetter", "addition"],
  { postCode: /\d{4}[A-Z]{2}/, houseNumber: /[1-9]\d{0,4}/, houseLetter: /[A-Z]?/, addition: /[A-Z0-9]{0,4}/ },
  "not a Straatbeeld address id"
)

export const idOf = (unit: Unit): Address.AddressId => Id.encode(unit)

/** The address an id names, refusing anything the SDK did not build. */
export const keyFromId = (id: string): Effect.Effect<Unit, InvalidParameters> => Id.decode(id)

export type FindAddressesError = AddressNotFound | LocatorUnavailable | UnitUnclear | UpstreamError

/** The address the query names, if the national register lists exactly that unit and Straatbeeld has one calendar for it. */
export const findAddresses = (request: Requester, answers: Answers, register: AddressRegister.Interface) =>
  Effect.fn("Straatbeeld.findAddresses")(function*(query: Address.AddressQuery): Effect.fn.Return<Address.Address, FindAddressesError> {
    const listed = yield* register.addresses(query.postCode)
    const found = yield* Option.match(AddressRegister.exactMatch(listed, query), {
      onNone: () => Effect.fail(Collector.notFoundFor(query)),
      onSome: Effect.succeed
    })
    const unit: Unit = { postCode: query.postCode, houseNumber: found.houseNumber, houseLetter: found.houseLetter, addition: found.addition }
    // The lookup always asks, and keeps each answer for the calendar that follows.
    const answered = yield* answerFor("address", unit, (key) => Effect.tap(request("address", key), (answer) => answers.keep(key, answer)))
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
