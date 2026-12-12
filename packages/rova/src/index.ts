/**
 * @kliko/rova: an Effect-native SDK for ROVA's public waste calendar API, and
 * the ROVA `WasteCollector` for `@kliko/core`.
 */
export { collectors, type Interface as RovaInterface, Rova, toCollector, toUnavailable } from "./Client.ts"
export * as RovaConfig from "./Config.ts"
export * as Coverage from "./Coverage.ts"
export {
  isRetryable,
  isTransient,
  MAX_RETRY_AFTER,
  TransportError,
  UnknownAddress,
  type UpstreamError,
  UpstreamDecodeError,
  UpstreamHttpError
} from "./errors.ts"
export type { FindAddressesError, Found } from "./operations/findAddresses.ts"
export type { SchedulesError } from "./operations/schedules.ts"
export * as Registry from "./Registry.ts"
export * as Retry from "./Retry.ts"
export * as RovaPickupType from "./schemas/PickupType.ts"
export * as Testing from "./Testing.ts"
export * as Wire from "./schemas/Wire.ts"
