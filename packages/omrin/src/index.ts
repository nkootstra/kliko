/**
 * @kliko/omrin: an Effect-native SDK for Omrin's public waste calendar form,
 * and the Omrin `WasteCollector` for `@kliko/core`.
 */
export { collectors, type Interface as OmrinInterface, Omrin, OPERATION_DEADLINE, toCollector, toUnavailable } from "./Client.ts"
export * as OmrinConfig from "./Config.ts"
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
export type { FindAddressesError } from "./operations/findAddresses.ts"
export type { SchedulesError } from "./operations/schedules.ts"
export * as Page from "./schemas/Page.ts"
export * as OmrinPickupType from "./schemas/PickupType.ts"
export * as Registry from "./Registry.ts"
export * as Retry from "./Retry.ts"
export * as Testing from "./Testing.ts"
export * as Wire from "./schemas/Wire.ts"
