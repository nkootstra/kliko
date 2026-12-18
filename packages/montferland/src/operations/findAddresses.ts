/**
 * The address lookup: the afvalwijzer's own sign-in form. It takes a
 * postcode, a number and one suffix field, and either signs the address in
 * (the calendar page then names it in its "Uw adres" block) or answers with
 * the form again and its own refusal ("Postcode of huisnummer incorrect !").
 * It names no municipality: routing is PDOK's.
 *
 * The suffix is the letter and the addition written together (`12A`, `12 3`,
 * `12A 3` are `A`, `3`, `A3`). The site's address list is its own: some real
 * units are refused, and a bare number may be taken where only units exist
 * (see `VERIFICATION.md`). So a signed-in address counts only when the page
 * names exactly the unit asked for: the same postcode, number, letter and
 * addition, none dropped or added. Anything else is `AddressNotFound`, never
 * another unit's calendar. Any other answer is an upstream error.
 */
import { type Address, AddressKey, type AddressNotFound, Collector, type InvalidParameters } from "@kliko/core"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import { type MontferlandError, UpstreamDecodeError } from "../errors.ts"
import { matches, namedAddress, type Unit } from "../schemas/Page.ts"
import type { Sessions } from "./session.ts"

/** An address id: postcode, number, letter and addition, `0000ZZ:4:A:2`. The SDK builds them and accepts only those. */
const Id = AddressKey.make(
  ["postCode", "houseNumber", "houseLetter", "addition"],
  { postCode: /\d{4}[A-Z]{2}/, houseNumber: /[1-9]\d{0,4}/, houseLetter: /[A-Z]?/, addition: /[A-Z0-9]{0,4}/ },
  "not a Montferland address id"
)

export const idOf = (unit: Unit): Address.AddressId => Id.encode(unit)

/** The unit an id names, refusing anything the SDK did not build. */
export const unitFromId = (id: string): Effect.Effect<Unit, InvalidParameters> => Id.decode(id)

/** The street and town the calendar page names, if it names exactly the unit; `None` when it names another. */
export const named = (operation: string, page: string, unit: Unit): Effect.Effect<ReturnType<typeof matches>, UpstreamDecodeError> =>
  Option.match(namedAddress(page), {
    onNone: () => Effect.fail(new UpstreamDecodeError({ operation, issue: "the calendar page names no address" })),
    onSome: (address) => Effect.succeed(matches(address, unit))
  })

export type FindAddressesError = AddressNotFound | MontferlandError

/** The address the query names, if the afvalwijzer knows exactly that unit. */
export const findAddresses = (sessions: Sessions) =>
  Effect.fn("Montferland.findAddresses")(function*(query: Address.AddressQuery): Effect.fn.Return<Address.Address, FindAddressesError> {
    const unit: Unit = {
      postCode: query.postCode,
      houseNumber: query.houseNumber,
      houseLetter: (query.houseLetter ?? "").toUpperCase(),
      addition: (query.addition ?? "").toUpperCase()
    }
    const session = yield* sessions
    const signedIn = yield* session.signIn(yield* session.form, unit)
    if (signedIn === "Unknown") return yield* Collector.notFoundFor(query)
    const found = yield* named("findAddresses", yield* session.calendarPage, unit)
    return yield* Option.match(found, {
      onNone: () => Effect.fail(Collector.notFoundFor(query)),
      onSome: ({ street, town }) =>
        Effect.succeed<Address.Address>({
          id: idOf(unit),
          street,
          houseNumber: unit.houseNumber,
          houseLetter: unit.houseLetter === "" ? null : unit.houseLetter,
          addition: unit.addition === "" ? null : unit.addition,
          postCode: query.postCode,
          city: town
        })
    })
  })
