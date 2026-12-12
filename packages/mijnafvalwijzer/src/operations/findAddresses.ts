/**
 * `GET /nl/{postcode}/{number}/{suffix}`: the address page.
 *
 * MijnAfvalwijzer knows addresses by postcode and house number, with the
 * house letter or addition as typed (`12A`, `12-2`). It cannot list the units
 * at a number, and its heading never repeats the letter or addition. So the
 * SDK asks for exactly what the person typed: the site answers for that
 * address or says it does not know it. It never drops a letter or addition to
 * find a calendar, and never offers a neighbouring unit.
 */
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { Address, type AddressNotFound, Collector, InvalidParameters } from "@kliko/core"
import { type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import type { Reader } from "./request.ts"

/** The letter and addition as the site's URL takes them: `A`, `2`, `A-2`. */
export const suffixOf = (query: Address.AddressQuery): string =>
  `${query.houseLetter ?? ""}${query.houseLetter !== undefined && query.addition !== undefined ? "-" : ""}${
    query.addition ?? ""
  }`

/** The page path for a query. Postcode, number and suffix are already normalized and URL-safe. */
export const pathOf = (query: Address.AddressQuery): string => {
  const suffix = suffixOf(query)
  return `/nl/${encodeURIComponent(query.postCode)}/${encodeURIComponent(query.houseNumber)}/${
    suffix === "" ? "" : encodeURIComponent(suffix)
  }`
}

/** Paths the SDK builds, and only those, are valid address ids. */
const PATH = /^\/nl\/\d{4}[A-Z]{2}\/\d{1,5}\/(?:[A-Z0-9]{1,6}(?:-[A-Z0-9]{1,6})?)?$/

/** The page path an address id names, refusing anything the SDK did not build. */
export const pathFromId = (id: string): Effect.Effect<string, InvalidParameters> =>
  PATH.test(id) ? Effect.succeed(id) : Effect.fail(new InvalidParameters({ message: "not a MijnAfvalwijzer address id" }))

export type FindAddressesError = AddressNotFound | UpstreamError

/**
 * The address the query names, as the site knows it. Not known is
 * {@link AddressNotFound}; a page whose heading names another address is an
 * unreadable response, never a substitute.
 */
export const findAddresses = (read: Reader) =>
  Effect.fn("MijnAfvalwijzer.findAddresses")(function*(
    query: Address.AddressQuery
  ): Effect.fn.Return<Arr.NonEmptyReadonlyArray<Address.Address>, FindAddressesError> {
    // No address data in span attributes or logs: the path is the address.
    const path = pathOf(query)
    const page = yield* read(path).pipe(
      Effect.catchTag("PageNotFound", () => Effect.fail(Collector.notFoundFor(query)))
    )
    const named = page.heading
    if (named.postCode !== query.postCode || named.houseNumber !== query.houseNumber) {
      return yield* new UpstreamDecodeError({ operation: "findAddresses", issue: "the page heading names another address" })
    }
    return Arr.of({
      id: Address.AddressId.make(path),
      street: named.street,
      houseNumber: query.houseNumber,
      houseLetter: query.houseLetter ?? null,
      addition: query.addition ?? null,
      postCode: query.postCode,
      city: named.city
    })
  })
