/**
 * The address lookup, over `GET /waste-calendar?postal_code=&house_number=&house_number_extension=&year=`.
 *
 * Rd4 has no separate address endpoint: its calendar endpoint is the check.
 * It answers 422 "We kunnen geen adres vinden" for anything it does not
 * know, including a made-up letter or addition at a real number, so the SDK
 * asks for exactly what the person typed and never drops a letter or
 * addition to find a calendar. Rd4 takes the letter and addition together in
 * one `house_number_extension` (`A`, `A2`, `2`), in any case.
 *
 * The answer names no address: no street, no town, no municipality. So the
 * address Kliko returns has a blank street and town (never one made up), and
 * the municipality is the one PDOK gave the `Calendar`, which routes only
 * addresses in a municipality the collector serves.
 */
import { Address, AddressKey, type AddressNotFound, Collector, type InvalidParameters, PlainDate } from "@kliko/core"
import * as Effect from "effect/Effect"
import { type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import { Answer, type Requester } from "./request.ts"
import type { Years } from "./years.ts"

/** The letter and addition as Rd4 takes them: `A`, `2`, `A2`. Already upper-case. */
export const extensionOf = (query: { readonly houseLetter?: string; readonly addition?: string }): string =>
  `${query.houseLetter ?? ""}${query.addition ?? ""}`

/** An address id: postcode, number and Rd4's extension, `0000ZZ:1:A2`. The SDK builds them and accepts only those. */
const Id = AddressKey.make(
  ["postCode", "houseNumber", "extension"],
  {
    postCode: /\d{4}[A-Z]{2}/,
    houseNumber: /[1-9]\d{0,4}/,
    extension: /[A-Z0-9]{0,5}/
  },
  "not an Rd4 address id"
)

export interface Key {
  readonly postCode: string
  readonly houseNumber: string
  readonly extension: string
}

export const idOf = (key: Key): Address.AddressId => Id.encode(key)

/** The address an id names, refusing anything the SDK did not build. */
export const keyFromId = (id: string): Effect.Effect<Key, InvalidParameters> => Id.decode(id)

/**
 * The query parameters for one calendar year. The postcode goes as `1234 AB`,
 * the spelling Rd4's validation message asks for; the extension only when
 * there is one, as Rd4's own site sends it.
 */
export const calendarParams = (key: Key, year: number): Record<string, string> => ({
  postal_code: `${key.postCode.slice(0, 4)} ${key.postCode.slice(4)}`,
  house_number: key.houseNumber,
  ...(key.extension === "" ? {} : { house_number_extension: key.extension }),
  year: String(year)
})

export type FindAddressesError = AddressNotFound | UpstreamError

/**
 * The address the query names, if Rd4 knows it: asked as the current year's
 * calendar. Not known is {@link AddressNotFound}. Rd4 publishes a year as a
 * whole before it starts, so "no calendar for this year" for the current
 * year is not an answer the SDK can give: it is unreadable, never "not found".
 */
export const findAddresses = (request: Requester, years: Years) =>
  Effect.fn("Rd4.findAddresses")(function*(query: Address.AddressQuery): Effect.fn.Return<Address.Address, FindAddressesError> {
    const key = { postCode: query.postCode, houseNumber: query.houseNumber, extension: extensionOf(query) }
    const year = PlainDate.toParts(yield* PlainDate.today()).year
    const answered = yield* request("address", "/waste-calendar", calendarParams(key, year))
    // The calendar that follows asks for this year too: it reads this answer instead of asking again.
    yield* years.keep(key, year, answered)
    return yield* Answer.$match(answered, {
      NoAddress: () => Effect.fail(Collector.notFoundFor(query)),
      NoYear: () => Effect.fail(new UpstreamDecodeError({ operation: "address", issue: "no calendar for the current year" })),
      Calendar: () =>
        Effect.succeed<Address.Address>({
          id: idOf(key),
          // Rd4 names neither: blank, never invented (see the module comment).
          street: "",
          houseNumber: query.houseNumber,
          houseLetter: query.houseLetter ?? null,
          addition: query.addition ?? null,
          postCode: query.postCode,
          city: ""
        })
    })
  })
