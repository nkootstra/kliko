/**
 * Which municipality a postcode is in. The `Calendar` asks this first and then
 * only the collector that serves that municipality, so an address is never
 * sent to providers that do not serve it.
 *
 * Only the postcode is looked up, never the house number: a Dutch postcode
 * (`1234AB`) lies within one municipality in practice, and the register never
 * needs to learn more of the address. Should a postcode ever straddle a
 * border, every municipality it touches is returned.
 */
import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import type { LocatorUnavailable } from "./errors.ts"
import type { Municipality, MunicipalityCode } from "./Municipality.ts"
import type { PostCode } from "./PostCode.ts"

export interface Interface {
  /** The register's display name, e.g. `PDOK`. Part of cache keys, so keep it stable. */
  readonly name: string
  /** Cached postcode answers containing a retired code cannot route a request, even during outages. */
  readonly retiredCodes?: ReadonlyArray<MunicipalityCode>
  /** The municipalities the postcode lies in. Empty when no address has this postcode. */
  readonly municipalities: (postCode: PostCode) => Effect.Effect<ReadonlyArray<Municipality>, LocatorUnavailable>
}

export class Locator extends Context.Service<Locator, Interface>()("@kliko/core/Locator") {}
