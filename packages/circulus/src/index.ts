/**
 * @kliko/circulus: an Effect-native SDK for Circulus's public waste calendar,
 * and the Circulus `WasteCollector` for `@kliko/core`.
 */
export { Circulus, collectors, type Interface as CirculusInterface, toCollector, toUnavailable } from "./Client.ts"
export * as CirculusConfig from "./Config.ts"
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
export type { FindAddressesError, Found } from "./operations/findAddresses.ts"
export type { SchedulesError } from "./operations/schedules.ts"
export * as Page from "./schemas/Page.ts"
export * as Registry from "./Registry.ts"
export * as Retry from "./Retry.ts"
export * as CirculusPickupType from "./schemas/PickupType.ts"
export * as Testing from "./Testing.ts"
export * as Wire from "./schemas/Wire.ts"
