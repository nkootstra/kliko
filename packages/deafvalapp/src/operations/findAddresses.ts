/**
 * The address lookup. DeAfvalApp cannot tell a real address from a mistyped
 * one: its data service answers an unknown house number with an empty body,
 * the same as a real home without kerbside pickups, and sometimes answers a
 * made-up addition with the main number's calendar. So the SDK checks the
 * address against the national register (the BAG, through the
 * `AddressRegister`), asked by postcode alone, and accepts exactly the unit
 * asked for: the same number, letter and addition, none dropped or added.
 * The owner's decision (December 2026); see `VERIFICATION.md`.
 *
 * The register also names the street and town. For an address without a
 * letter or addition DeAfvalApp is not asked at all.
 *
 * A unit with a letter or addition is checked once more. DeAfvalApp knows
 * many units under no spelling at all (December 2026: 17 of 46 sampled units
 * had no days while their bare number had), and its own website then shows
 * nothing too. Kliko can't tell a unit without pickups from one DeAfvalApp
 * doesn't know, so such a unit is "not found", never "no pickups" and never
 * the bare number's calendar: the person can ask for the bare number
 * themselves. Only days from today count. A unit with days, or one whose bare
 * number has none either, is found. The owner's decision (13 December 2026); see `VERIFICATION.md`.
 */
import { Address, AddressRegister, type AddressNotFound, Collector, InvalidParameters, type LocatorUnavailable, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import type { UpstreamError } from "../errors.ts"
import type { Requester } from "./request.ts"

/** An address id: postcode, number, letter and addition, `0000ZZ:4:A:2`. The SDK builds them and accepts only those. */
const ID = /^(\d{4}[A-Z]{2}):([1-9]\d{0,4}):([A-Z]?):([A-Z0-9]{0,4})$/

export interface Key {
  readonly postCode: string
  readonly houseNumber: string
  readonly houseLetter: string
  readonly addition: string
}

export const idOf = (key: Key): Address.AddressId =>
  Address.AddressId.make(`${key.postCode}:${key.houseNumber}:${key.houseLetter}:${key.addition}`)

/** The address an id names, refusing anything the SDK did not build. */
export const keyFromId = (id: string): Effect.Effect<Key, InvalidParameters> => {
  const match = ID.exec(id)
  return match === null
    ? Effect.fail(new InvalidParameters({ message: "not a DeAfvalApp address id" }))
    : Effect.succeed({ postCode: match[1] ?? "", houseNumber: match[2] ?? "", houseLetter: match[3] ?? "", addition: match[4] ?? "" })
}

/**
 * The query parameters for an address, as DeAfvalApp's own apps send them:
 * the letter and addition together in `huisnrtoev` (`A`, `2`, `A2`), empty
 * when there is none; `straatId=0` (streets are only for Belgium).
 */
export const scheduleParams = (key: Key): Record<string, string> => ({
  service: "OPHAALSCHEMA",
  land: "NL",
  postcode: key.postCode,
  straatId: "0",
  huisnr: key.houseNumber,
  huisnrtoev: `${key.houseLetter}${key.addition}`
})

export type FindAddressesError = AddressNotFound | LocatorUnavailable | UpstreamError

/**
 * Whether DeAfvalApp lists days for the unit from today on, or none for its bare number either.
 * Past days don't count: an answer keeps the whole current year, so a unit that once had a
 * calendar would otherwise pass.
 */
const unitKnown = (request: Requester, key: Key): Effect.Effect<boolean, UpstreamError> =>
  Effect.gen(function*() {
    const today = yield* PlainDate.today()
    const ahead = (listed: ReadonlyArray<{ readonly date: PlainDate.PlainDate }>) => Arr.some(listed, (e) => e.date >= today)
    if (ahead(yield* request("address", scheduleParams(key)))) return true
    return !ahead(yield* request("address", scheduleParams({ ...key, houseLetter: "", addition: "" })))
  })

/** The address the query names, if the national register lists exactly that unit (and DeAfvalApp knows a unit). */
export const findAddresses = (request: Requester, register: AddressRegister.Interface) =>
  Effect.fn("DeAfvalApp.findAddresses")(function*(query: Address.AddressQuery): Effect.fn.Return<Address.Address, FindAddressesError> {
    const listed = yield* register.addresses(query.postCode)
    const found = yield* Option.match(AddressRegister.exactMatch(listed, query), {
      onNone: () => Effect.fail(Collector.notFoundFor(query)),
      onSome: Effect.succeed
    })
    const key: Key = { postCode: query.postCode, houseNumber: found.houseNumber, houseLetter: found.houseLetter, addition: found.addition }
    if ((found.houseLetter !== "" || found.addition !== "") && !(yield* unitKnown(request, key))) {
      return yield* Collector.notFoundFor(query)
    }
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
