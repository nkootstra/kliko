/**
 * @kliko/rd4: an Effect-native SDK for Rd4's public waste calendar API, and
 * the `WasteCollector`s on it (Rd4, Gemeente Maastricht, Geul en Maas) for
 * `@kliko/core`.
 */
export { collectors, type Interface as Rd4Interface, Rd4, toCollector, toSchedules, toUnavailable } from "./Client.ts"
export * as Coverage from "./Coverage.ts"
export {
  isRetryable,
  isTransient,
  MAX_RETRY_AFTER,
  TransportError,
  type UpstreamError,
  UpstreamDecodeError,
  UpstreamHttpError
} from "./errors.ts"
export type { CalendarError } from "./operations/calendar.ts"
export type { FindAddressesError } from "./operations/findAddresses.ts"
export * as Rd4Config from "./Config.ts"
export * as Rd4PickupType from "./schemas/PickupType.ts"
export * as Registry from "./Registry.ts"
export * as Retry from "./Retry.ts"
export * as Testing from "./Testing.ts"
export * as Wire from "./schemas/Wire.ts"
