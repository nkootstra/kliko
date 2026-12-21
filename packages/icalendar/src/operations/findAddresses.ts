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
 * also gives the street and town, which the result page does not name.
 *
 * Additions follow the source. Borsele's form takes a number and letter
 * only and refused every addition tried, so there an address with one is
 * "not found" without asking anyone (the owner's decision, see
 * `VERIFICATION.md`). Goes's site knows units at the page its own form
 * sends residents to (`12-3`, `12A3` with a letter, `12B101` for an addition
 * that starts with a letter), and its result page decides as for any other
 * address. That spelling can name two units (`12` with addition `A3`, and
 * `12A` with addition `3`): when the register lists another unit with the
 * same spelling, the page could be that household's, so the unit is "not
 * found", never either one's days.
 */
import { Address, AddressKey, AddressRegister, type AddressNotFound, Collector, type InvalidParameters, type LocatorUnavailable } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import type { UpstreamError } from "../errors.ts"
import type { Sitebox } from "../Registry.ts"
import { house, type Key } from "../schemas/Page.ts"
import type { Requester } from "./request.ts"

/** An address id: postcode, number, letter and addition, `0000ZZ:4:A:2`. The SDK builds them and accepts only those. */
const Id = AddressKey.make(
  ["postCode", "houseNumber", "houseLetter", "addition"],
  { postCode: /\d{4}[A-Z]{2}/, houseNumber: /[1-9]\d{0,4}/, houseLetter: /[A-Z]?/, addition: /[A-Z0-9]{0,6}/ },
  "not an iCalendar address id"
)

/**
 * The id the SDK built before it took additions (Borsele only, `0000ZZ:4:A`): three parts, no
 * addition. Such ids stay in the response cache for up to 30 days after an upgrade, so they are
 * still read, as the same address with no addition. The SDK never builds one any more.
 */
const LegacyId = AddressKey.make(
  ["postCode", "houseNumber", "houseLetter"],
  { postCode: /\d{4}[A-Z]{2}/, houseNumber: /[1-9]\d{0,4}/, houseLetter: /[A-Z]?/ },
  "not an iCalendar address id"
)

export const idOf = (key: Key): Address.AddressId => Id.encode(key)

/** The address an id names, refusing anything the SDK did not build (now or before it took additions). */
export const keyFromId = (id: string): Effect.Effect<Key, InvalidParameters> =>
  Option.match(Option.orElse(Id.read(id), () => Option.map(LegacyId.read(id), (legacy): Key => ({ ...legacy, addition: "" }))), {
    onNone: () => Id.decode(id),
    onSome: Effect.succeed
  })

/** Whether the register lists another unit whose page the site spells the same as this unit's (`house`). */
export const spellingIsShared = (listed: ReadonlyArray<AddressRegister.RegisteredAddress>, key: Key): boolean =>
  Arr.some(listed, (a) =>
    !(a.houseNumber === key.houseNumber && a.houseLetter === key.houseLetter && a.addition === key.addition) &&
    house({ postCode: key.postCode, houseNumber: a.houseNumber, houseLetter: a.houseLetter, addition: a.addition }) === house(key))

export type FindAddressesError = AddressNotFound | LocatorUnavailable | UpstreamError

/** The address the query names, if the register lists exactly that unit and the municipality's result page knows it. */
export const findAddresses = (source: Sitebox, request: Requester, register: AddressRegister.Interface) =>
  Effect.fn("ICalendar.findAddresses")(function*(query: Address.AddressQuery): Effect.fn.Return<Address.Address, FindAddressesError> {
    if (query.addition !== undefined && source.additions === "refused") return yield* Collector.notFoundFor(query)
    const listed = yield* register.addresses(query.postCode)
    const found = yield* Option.match(AddressRegister.exactMatch(listed, query), {
      onNone: () => Effect.fail(Collector.notFoundFor(query)),
      onSome: Effect.succeed
    })
    const key: Key = { postCode: query.postCode, houseNumber: found.houseNumber, houseLetter: found.houseLetter, addition: found.addition }
    if (source.additions === "hyphenBetweenDigits" && spellingIsShared(listed, key)) return yield* Collector.notFoundFor(query)
    const page = yield* request.page("address", key)
    if (!page.known) return yield* Collector.notFoundFor(query)
    return {
      id: idOf(key),
      street: found.street,
      houseNumber: found.houseNumber,
      houseLetter: found.houseLetter === "" ? null : found.houseLetter,
      addition: found.addition === "" ? null : found.addition,
      postCode: query.postCode,
      city: found.city
    }
  })
