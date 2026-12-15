/**
 * The addresses the national register (the BAG) lists under one postcode.
 *
 * For a collector whose upstream cannot tell a real address from a mistyped
 * one (DeAfvalApp answers an unknown house number with an empty calendar, the
 * same as a real home without kerbside pickups), the collector checks the
 * address against the register itself. Only the postcode is looked up, as
 * with the {@link Locator}: the register never learns the house number, and
 * the match is made locally.
 */
import * as Arr from "effect/Array"
import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import type { AddressQuery } from "./Address.ts"
import type { LocatorUnavailable } from "./errors.ts"
import type { MunicipalityCode } from "./Municipality.ts"
import type { PostCode } from "./PostCode.ts"

/** One address the register lists: a house, flat, shop or other unit. */
export interface RegisteredAddress {
  readonly houseNumber: string
  /** `""` when the address has none; uppercase. */
  readonly houseLetter: string
  /** `""` when the address has none; uppercase. */
  readonly addition: string
  readonly street: string
  readonly city: string
  /**
   * The municipality (CBS code) the register places this address in. A postcode
   * can cross a municipal border, so each address carries its own.
   */
  readonly municipality: MunicipalityCode
}

export interface Interface {
  /** The register's display name, e.g. `PDOK`. */
  readonly name: string
  /** Every address under the postcode. Empty when the postcode has none. */
  readonly addresses: (postCode: PostCode) => Effect.Effect<ReadonlyArray<RegisteredAddress>, LocatorUnavailable>
}

export class AddressRegister extends Context.Service<AddressRegister, Interface>()("@kliko/core/AddressRegister") {}

/**
 * The listed address that is exactly the one asked for: the same number,
 * letter and addition, none dropped or added. `12` never matches `12A`, and
 * `12A` never matches `12`.
 */
export const exactMatch = (
  listed: ReadonlyArray<RegisteredAddress>,
  query: AddressQuery
): Option.Option<RegisteredAddress> =>
  Arr.findFirst(listed, (a) =>
    a.houseNumber === query.houseNumber &&
    a.houseLetter === (query.houseLetter ?? "") &&
    a.addition === (query.addition ?? ""))
