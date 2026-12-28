/**
 * @kliko/reinis: an Effect-native SDK for Reinis's public waste calendar (the
 * calendar behind reinis.nl's own page), and the Reinis `WasteCollector`
 * (Nissewaard and Voorne aan Zee) for `@kliko/core`.
 */
export { collectors, type Interface as ReinisInterface, Reinis, toCollector, toSchedules, toUnavailable } from "./Client.ts"
export * as Coverage from "./Coverage.ts"
export {
  isRetryable,
  isTransient,
  MAX_RETRY_AFTER,
  NoData,
  TransportError,
  type UpstreamError,
  UpstreamDecodeError,
  UpstreamHttpError
} from "./errors.ts"
export type { CalendarError } from "./operations/calendar.ts"
export type { FindAddressesError, Found } from "./operations/findAddresses.ts"
export * as ReinisConfig from "./Config.ts"
export * as ReinisPickupType from "./schemas/PickupType.ts"
export * as Registry from "./Registry.ts"
export * as Retry from "./Retry.ts"
export * as Testing from "./Testing.ts"
export * as Wire from "./schemas/Wire.ts"
