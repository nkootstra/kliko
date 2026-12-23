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
 * id there is no calendar to ask for. When a reply has such rows, only the row with exactly the letter and addition
 * asked for counts: every looser reading (the only home at a number, a unit written in other fields) rests on seeing
 * all units that have a calendar, and here some do not.
 */
const withId = (query: Address.AddressQuery, rows: ReadonlyArray<Wire.AddressData>): ReadonlyArray<Address.Address> => {
  const known = Arr.getSomes(Arr.map(rows, (row) => Option.map(asAddressId(row.UniqueId), (id) => toAddress(id, row))))
  if (known.length === rows.length) return known
  return Arr.filter(known, (a) => a.houseLetter === (query.houseLetter ?? null) && a.addition === (query.addition ?? null))
}

const asAddressId = Schema.decodeUnknownOption(Address.AddressId)

const Response = Wire.FetchAddressResponse

/** How many refusals in a row, each with the tenant recognised in between, make an address unknown. */
const REFUSALS = 3

/** Between two refusals. */
const PAUSE = "500 millis"

export type FetchAddressError = AddressNotFound | UpstreamError

/**
 * Every address upstream returns for the query. Upstream filters by postcode,
 * number and (as a prefix; ACV ignores it) letter, so this can be the building plus its units.
 * An empty result is {@link AddressNotFound}, never an empty success.
 *
 * A tenant with `refusesUnknown` answers an address it does not know with 164, which is also Ximmio's outage, and an
 * outage can come and go from one call to the next. So a 164 there is "not found" only after {@link REFUSALS} in a
 * row, {@link PAUSE} apart, with Ximmio recognising the tenant (`recognises`) between each. One check that fails, and
 * it stays the outage it is at every other tenant.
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
    const confirmed = (refusals: number): typeof lookup =>
      lookup.pipe(
        Effect.catchIf(isUnknownCompany, (refused) =>
          refusesUnknown === undefined
            ? Effect.fail(refused)
            : refusals === REFUSALS
            ? Effect.succeed([])
            : Effect.flatMap(recognises(caller, tenant, refusesUnknown)(), (recognised) =>
              recognised ? Effect.delay(confirmed(refusals + 1), PAUSE) : Effect.fail(refused)))
      )
    const rows = yield* confirmed(1)
    const addresses = withId(query, rows)
    if (Arr.isReadonlyArrayNonEmpty(addresses)) return addresses
    return yield* Collector.notFoundFor(query)
  })
