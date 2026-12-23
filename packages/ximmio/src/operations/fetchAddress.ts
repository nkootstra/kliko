/**
 * `POST /FetchAdress` (the typo is upstream's).
 */
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { Address, type AddressNotFound, Collector } from "@kliko/core"
import { isUnknownCompany, type UpstreamError } from "../errors.ts"
import * as Wire from "../schemas/Wire.ts"
import type { Tenant } from "../Tenant.ts"
import { recognises } from "./getCalendar.ts"
import type { Caller } from "./request.ts"

/** Upstream pads empty letters and additions with a space. */
const blankToNull = (value: string | null): string | null => {
  const trimmed = value?.trim() ?? ""
  return trimmed === "" ? null : trimmed.toUpperCase()
}

/** One upstream address as the domain {@link Address}. */
const toAddress = (id: Address.AddressId, data: Wire.AddressData): Address.Address => ({
  id,
  street: data.Street.trim(),
  houseNumber: data.HouseNumber.trim(),
  houseLetter: blankToNull(data.HouseLetter),
  addition: blankToNull(data.HouseNumberAddition),
  postCode: data.ZipCode.replace(/\s+/g, "").toUpperCase(),
  city: data.City.trim()
})

/**
 * The rows with an address id. Area lists units without one (holiday parks: hundreds at one number), and without an
 * id there is no calendar to ask for. When such rows are left out and one unit remains that is not exactly the one
 * asked for, that unit goes too: `Collector.selectAddress` would take it as the only home at the number.
 */
const withId = (query: Address.AddressQuery, rows: ReadonlyArray<Wire.AddressData>): ReadonlyArray<Address.Address> => {
  const known = Arr.getSomes(Arr.map(rows, (row) => Option.map(asAddressId(row.UniqueId), (id) => toAddress(id, row))))
  if (known.length === rows.length) return known
  const letter = query.houseLetter ?? null
  const sameLetter = letter === null ? known : Arr.filter(known, (a) => a.houseLetter === letter)
  const exact = Arr.some(sameLetter, (a) => a.houseLetter === letter && a.addition === (query.addition ?? null))
  return exact || sameLetter.length > 1 ? known : []
}

const asAddressId = Schema.decodeUnknownOption(Address.AddressId)

const Response = Wire.FetchAddressResponse

export type FetchAddressError = AddressNotFound | UpstreamError

/**
 * Every address upstream returns for the query. Upstream filters by postcode,
 * number and (as a prefix) letter, so this can be the building plus its units.
 * An empty result is {@link AddressNotFound}, never an empty success.
 *
 * A tenant with `refusesUnknown` answers an address it does not know with 164, which is also Ximmio's outage. A 164
 * there is "not found" only when Ximmio recognises the tenant (`recognises`) and refuses the same address again;
 * otherwise it stays the outage it is at every other tenant.
 */
export const fetchAddress = (caller: Caller, tenant: Pick<Tenant, "host" | "companyCode" | "refusesUnknown">) =>
  Effect.fn("Ximmio.fetchAddress")(function*(
    query: Address.AddressQuery
  ): Effect.fn.Return<Arr.NonEmptyReadonlyArray<Address.Address>, FetchAddressError> {
    // No address data in span attributes: traces may leave the Worker (OTLP).
    const { refusesUnknown } = tenant
    const lookup = caller({
      operation: "fetchAddress",
      path: "FetchAdress",
      host: tenant.host,
      request: Wire.FetchAddressRequest,
      response: Response,
      ...(refusesUnknown === undefined ? {} : { refusalIsAnswer: true }),
      body: {
        houseNumber: query.houseNumber,
        companyCode: tenant.companyCode,
        postCode: query.postCode,
        houseLetter: query.houseLetter ?? ""
      }
    })
    const rows = yield* refusesUnknown === undefined ? lookup : lookup.pipe(
      Effect.catchIf(isUnknownCompany, (refused) =>
        Effect.flatMap(recognises(caller, tenant)(), (recognised) =>
          recognised
            ? Effect.catchIf(lookup, isUnknownCompany, () => Effect.succeed<ReadonlyArray<Wire.AddressData>>([]))
            : Effect.fail(refused)))
    )
    const addresses = withId(query, rows)
    if (Arr.isReadonlyArrayNonEmpty(addresses)) return addresses
    return yield* Collector.notFoundFor(query)
  })
