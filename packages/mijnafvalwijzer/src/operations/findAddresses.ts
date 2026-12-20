/**
 * `GET /nl/{postcode}/{number}/{suffix}`: the address page.
 *
 * MijnAfvalwijzer knows addresses by postcode and house number, with the
 * house letter or addition as typed (`12A`, `12-2`). It cannot list the units
 * at a number, and its heading never repeats the letter or addition. So the
 * SDK asks for the letter and addition the person typed: the site answers for
 * that address or says it does not know it. A unit with both is written
 * `A-2`, and where the site does not know that, `A2`: the site knows some
 * such units by the joined form only (Rotterdam, 20 December 2026). `A2` is
 * asked only when the address register (postcode only) lists no unit at that
 * number with no letter and addition `A2`, whose page it would be. It never
 * drops a letter or addition to find a calendar, and never offers a
 * neighbouring unit.
 */
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import { Address, type AddressNotFound, type AddressRegister, Collector, InvalidParameters, type LocatorUnavailable } from "@kliko/core"
import { type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import type { Reader } from "./request.ts"

/** The letter and addition as the site's URL takes them: `A`, `2`, `A-2`. */
export const suffixOf = (query: Address.AddressQuery): string =>
  `${query.houseLetter ?? ""}${query.houseLetter !== undefined && query.addition !== undefined ? "-" : ""}${
    query.addition ?? ""
  }`

const pathWith = (query: Address.AddressQuery, suffix: string): string =>
  `/nl/${encodeURIComponent(query.postCode)}/${encodeURIComponent(query.houseNumber)}/${
    suffix === "" ? "" : encodeURIComponent(suffix)
  }`

/** The page path for a query. Postcode, number and suffix are already normalized and URL-safe. */
export const pathOf = (query: Address.AddressQuery): string => pathWith(query, suffixOf(query))

/**
 * The second spelling of a unit with both a letter and an addition, `A2`, asked only when the site does not know
 * `A-2`. None for any other address: a bare number, a letter alone or an addition alone has one spelling.
 */
export const joinedPathOf = (query: Address.AddressQuery): Option.Option<string> =>
  query.houseLetter !== undefined && query.addition !== undefined
    ? Option.some(pathWith(query, `${query.houseLetter}${query.addition}`))
    : Option.none()

/** Paths the SDK builds, and only those, are valid address ids. */
const PATH = /^\/nl\/\d{4}[A-Z]{2}\/\d{1,5}\/(?:[A-Z0-9]{1,6}(?:-[A-Z0-9]{1,6})?)?$/

/** The page path an address id names, refusing anything the SDK did not build. */
export const pathFromId = (id: string): Effect.Effect<string, InvalidParameters> =>
  PATH.test(id) ? Effect.succeed(id) : Effect.fail(new InvalidParameters({ message: "not a MijnAfvalwijzer address id" }))

/** `LocatorUnavailable`: the address register, read only to decide whether the joined spelling may be asked. */
export type FindAddressesError = AddressNotFound | UpstreamError | LocatorUnavailable

export interface FindOptions {
  /** The register to read for this lookup instead of the SDK's own (a caller that reads it too, to share one read). */
  readonly register?: AddressRegister.Interface
}

/**
 * Whether the register lists a unit at the query's number with no letter and the joined form as its addition: the
 * site's path for it is the same as the joined spelling's, so that page could be another household's.
 */
export const joinedIsTaken = (listed: ReadonlyArray<AddressRegister.RegisteredAddress>, query: Address.AddressQuery): boolean => {
  const joined = `${query.houseLetter ?? ""}${query.addition ?? ""}`.toUpperCase()
  return Arr.some(listed, (a) => a.houseNumber === query.houseNumber && a.houseLetter === "" && a.addition.toUpperCase() === joined)
}

/**
 * The address the query names, as the site knows it. Not known is
 * {@link AddressNotFound}; a page whose heading names another address is an
 * unreadable response, never a substitute.
 */
export const findAddresses = (read: Reader, register: AddressRegister.Interface) =>
  Effect.fn("MijnAfvalwijzer.findAddresses")(function*(
    query: Address.AddressQuery,
    options: FindOptions = {}
  ): Effect.fn.Return<Arr.NonEmptyReadonlyArray<Address.Address>, FindAddressesError> {
    // No address data in span attributes or logs: the path is the address.
    const notFound = () => Effect.fail(Collector.notFoundFor(query))
    const at = (path: string) => Effect.map(read(path), (page) => ({ path, page }))
    // Only the site's own "unknown address" moves on to the second spelling; any failure stays a failure.
    const { path, page } = yield* at(pathOf(query)).pipe(
      Effect.catchTag("PageNotFound", () =>
        Option.match(joinedPathOf(query), {
          onNone: notFound,
          // Never where the register has a unit whose addition alone is spelled the same (a register outage is
          // an outage, never an unguarded `A2`).
          onSome: (joined) =>
            Effect.flatMap(
              (options.register ?? register).addresses(query.postCode),
              (listed) => joinedIsTaken(listed, query) ? notFound() : at(joined).pipe(Effect.catchTag("PageNotFound", notFound))
            )
        }))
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
