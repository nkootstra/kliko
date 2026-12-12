/**
 * `POST /FetchAdress` (the typo is upstream's).
 */
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as SchemaGetter from "effect/SchemaGetter"
import { Address, type AddressNotFound, Collector } from "@kliko/core"
import type { UpstreamError } from "../errors.ts"
import * as Wire from "../schemas/Wire.ts"
import type { Tenant } from "../Tenant.ts"
import type { Caller } from "./request.ts"

/** Upstream pads empty letters and additions with a space. */
const blankToNull = (value: string | null): string | null => {
  const trimmed = value?.trim() ?? ""
  return trimmed === "" ? null : trimmed.toUpperCase()
}

/** Decodes one upstream address into the domain {@link Address}. Decode-only. */
export const AddressFromWire = Wire.AddressData.pipe(
  Schema.decodeTo(Address.Address, {
    decode: SchemaGetter.transform((data: Wire.AddressData) => ({
      id: data.UniqueId,
      street: data.Street.trim(),
      houseNumber: data.HouseNumber.trim(),
      houseLetter: blankToNull(data.HouseLetter),
      addition: blankToNull(data.HouseNumberAddition),
      postCode: data.ZipCode.replace(/\s+/g, "").toUpperCase(),
      city: data.City.trim()
    })),
    encode: SchemaGetter.forbidden(() => "Addresses are not encoded back to the wire format")
  })
)

const Response = Wire.envelope(AddressFromWire)

export type FetchAddressError = AddressNotFound | UpstreamError

/**
 * Every address upstream returns for the query. Upstream filters by postcode,
 * number and (as a prefix) letter, so this can be the building plus its units.
 * An empty result is {@link AddressNotFound}, never an empty success.
 */
export const fetchAddress = (caller: Caller, tenant: Pick<Tenant, "host" | "companyCode">) =>
  Effect.fn("Ximmio.fetchAddress")(function*(
    query: Address.AddressQuery
  ): Effect.fn.Return<Arr.NonEmptyReadonlyArray<Address.Address>, FetchAddressError> {
    // No address data in span attributes: traces may leave the Worker (OTLP).
    const addresses = yield* caller({
      operation: "fetchAddress",
      path: "FetchAdress",
      host: tenant.host,
      request: Wire.FetchAddressRequest,
      response: Response,
      body: {
        houseNumber: query.houseNumber,
        companyCode: tenant.companyCode,
        postCode: query.postCode,
        houseLetter: query.houseLetter ?? ""
      }
    })
    if (Arr.isReadonlyArrayNonEmpty(addresses)) return addresses
    return yield* Collector.notFoundFor(query)
  })
