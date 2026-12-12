/**
 * `GET /adressen/{postcode}:{number}`.
 */
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { Address, type AddressNotFound, Collector, type Municipality } from "@kliko/core"
import type { UpstreamError } from "../errors.ts"
import * as Wire from "../schemas/Wire.ts"
import type { Caller } from "./request.ts"

/** Where a call goes, and which municipalities the deployment may answer for. */
export interface AddressTarget {
  readonly host: string
  readonly served: ReadonlyArray<Municipality.Municipality>
}

const normalize = (value: string | null | undefined): string => (value ?? "").replace(/\s+/g, "").toUpperCase()

const orNull = (value: string): string | null => (value === "" ? null : value)

/**
 * Whether an upstream address is the one the query names: same postcode and
 * number always; same letter and addition when the query gives them. Without
 * a letter or addition every unit at the number stays a candidate, and
 * `Collector.selectAddress` picks the bare one or reports the ambiguity.
 */
export const matches = (query: Address.AddressQuery, data: Wire.AddressData): boolean =>
  normalize(data.postcode) === query.postCode &&
  normalize(String(data.huisnummer)) === query.houseNumber &&
  (query.houseLetter === undefined || normalize(data.huisletter) === query.houseLetter) &&
  (query.addition === undefined || normalize(data.toevoeging) === query.addition)

/**
 * Whether the address lies in a municipality this deployment is verified for.
 * Upstream says so in `gemeenteId` (a CBS code); an address it places
 * elsewhere is not ours to answer for. Without a `gemeenteId` the locator's
 * routing stands on its own.
 */
export const isServed = (served: ReadonlyArray<Municipality.Municipality>, data: Wire.AddressData): boolean =>
  data.gemeenteId === undefined || data.gemeenteId === null ||
  Arr.some(served, (m) => Number(m.code) === data.gemeenteId)

/** The domain address for an upstream one with a BAG id. */
export const toAddress = (data: Wire.AddressData): Address.Address => ({
  id: Address.AddressId.make(data.bagid.trim()),
  street: (data.straat ?? "").trim(),
  houseNumber: String(data.huisnummer).trim(),
  houseLetter: orNull(normalize(data.huisletter)),
  addition: orNull(normalize(data.toevoeging)),
  postCode: normalize(data.postcode),
  city: (data.woonplaats ?? "").trim()
})

export type FindAddressesError = AddressNotFound | UpstreamError

/**
 * Every address at the queried number that matches the query, has a BAG id
 * and lies in a served municipality. Upstream's answer is checked, never
 * trusted: an address that does not match is dropped, and nothing left is
 * {@link AddressNotFound}, never a fallback to the first result.
 */
export const findAddresses = (caller: Caller, target: AddressTarget) =>
  Effect.fn("Opzet.findAddresses")(function*(
    query: Address.AddressQuery
  ): Effect.fn.Return<Arr.NonEmptyReadonlyArray<Address.Address>, FindAddressesError> {
    // No address data in span attributes: traces may leave the Worker (OTLP).
    const list = yield* caller({
      operation: "findAddresses",
      host: target.host,
      path: `/adressen/${encodeURIComponent(query.postCode)}:${encodeURIComponent(query.houseNumber)}`,
      response: Wire.AddressList
    })
    const addresses = Arr.map(
      Arr.filter(list, (data) => data.bagid.trim() !== "" && matches(query, data) && isServed(target.served, data)),
      toAddress
    )
    if (Arr.isReadonlyArrayNonEmpty(addresses)) return addresses
    return yield* Collector.notFoundFor(query)
  })
