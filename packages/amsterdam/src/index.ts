/**
 * @kliko/amsterdam: an Effect-native SDK for Gemeente Amsterdam's open
 * Afvalwijzer data, and the Amsterdam `WasteCollector` for `@kliko/core`.
 */
export { Amsterdam, collectors, type Interface as AmsterdamInterface, toCollector, toUnavailable } from "./Client.ts"
export * as AmsterdamConfig from "./Config.ts"
export * as Coverage from "./Coverage.ts"
export {
  ApiKeyRefused,
  isRetryable,
  isTransient,
  MAX_RETRY_AFTER,
  TransportError,
  type UpstreamError,
  UpstreamDecodeError,
  UpstreamHttpError
} from "./errors.ts"
export * as IsoWeek from "./IsoWeek.ts"
export type { FindAddressesError, Key } from "./operations/findAddresses.ts"
export type { SchedulesError } from "./operations/schedules.ts"
export * as Registry from "./Registry.ts"
export * as Retry from "./Retry.ts"
export * as Rule from "./schemas/Rule.ts"
export * as Testing from "./Testing.ts"
export * as Wire from "./schemas/Wire.ts"
