/**
 * @kliko/afvalinfolijn: an Effect-native SDK for GSD's Afvalinfolijn API (the
 * Afvalinfolijn and Afvalinzicht apps), and the `WasteCollector`s on it
 * (Bergen (L), Oosterhout) for `@kliko/core`.
 */
export { Afvalinfolijn, collectors, type Interface as AfvalinfolijnInterface, toCollector, toSchedules, toUnavailable } from "./Client.ts"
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
export type { FindAddressesError, Found } from "./operations/findAddresses.ts"
export * as AfvalinfolijnConfig from "./Config.ts"
export * as AfvalinfolijnPickupType from "./schemas/PickupType.ts"
export * as Registry from "./Registry.ts"
export * as Retry from "./Retry.ts"
export * as Testing from "./Testing.ts"
export * as Wire from "./schemas/Wire.ts"
