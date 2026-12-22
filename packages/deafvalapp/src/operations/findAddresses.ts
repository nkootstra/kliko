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
import { Address, AddressKey, AddressRegister, type AddressNotFound, Collector, type InvalidParameters, type LocatorUnavailable, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import type { UpstreamError } from "../errors.ts"
import type { Answers } from "./answers.ts"
import type { Requester } from "./request.ts"

/** An address id: postcode, number, letter and addition, `0000ZZ:4:A:2`. The SDK builds them and accepts only those. */
const Id = AddressKey.make(
  ["postCode", "houseNumber", "houseLetter", "addition"],
  {
    postCode: /\d{4}[A-Z]{2}/,
    houseNumber: /[1-9]\d{0,4}/,
    houseLetter: /[A-Z]?/,
    addition: /[A-Z0-9]{0,4}/
  },
  "not a DeAfvalApp address id"
)

export interface Key {
  readonly postCode: string
  readonly houseNumber: string
  readonly houseLetter: string
  readonly addition: string
}

export const idOf = (key: Key): Address.AddressId => Id.encode(key)

/** The address an id names, refusing anything the SDK did not build. */
export const keyFromId = (id: string): Effect.Effect<Key, InvalidParameters> => Id.decode(id)

const suffix = (unit: Pick<Key, "houseLetter" | "addition">) => unit.houseLetter + unit.addition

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
  huisnrtoev: suffix(key)
})

export type FindAddressesError = AddressNotFound | LocatorUnavailable | UpstreamError

/**
 * Whether DeAfvalApp lists days for the unit from today on, or none for its bare number either.
 * Past days don't count: an answer keeps the whole current year, so a unit that once had a
 * calendar would otherwise pass.
 */
const unitKnown = (request: Requester, answers: Answers, key: Key): Effect.Effect<boolean, UpstreamError> =>
  Effect.gen(function*() {
    const today = yield* PlainDate.today()
    const ahead = (listed: ReadonlyArray<{ readonly date: PlainDate.PlainDate }>) => Arr.some(listed, (e) => e.date >= today)
    const listed = yield* request("address", scheduleParams(key))
    // The calendar that follows asks for the same URL: it reads this answer instead of asking again.
    yield* answers.keep(key, listed)
    if (ahead(listed)) return true
    return !ahead(yield* request("address", scheduleParams({ ...key, houseLetter: "", addition: "" })))
  })

/** The address the query names, if the national register lists exactly that unit (and DeAfvalApp knows a unit). */
export const findAddresses = (request: Requester, answers: Answers, register: AddressRegister.Interface) =>
  Effect.fn("DeAfvalApp.findAddresses")(function*(query: Address.AddressQuery): Effect.fn.Return<Address.Address, FindAddressesError> {
    const listed = yield* register.addresses(query.postCode)
    const found = yield* Option.match(AddressRegister.exactMatch(listed, query), {
      onNone: () => Effect.fail(Collector.notFoundFor(query)),
      onSome: Effect.succeed
    })
    const key: Key = { postCode: query.postCode, houseNumber: found.houseNumber, houseLetter: found.houseLetter, addition: found.addition }
    const extension = suffix(found)
    if (extension !== "") {
      // A letter A with addition 2 and a single addition A2 share one upstream calendar.
      const shared = Arr.some(listed, (unit) =>
        unit.houseNumber === found.houseNumber &&
        (unit.houseLetter !== found.houseLetter || unit.addition !== found.addition) &&
        suffix(unit) === extension)
      if (shared || !(yield* unitKnown(request, answers, key))) return yield* Collector.notFoundFor(query)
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
