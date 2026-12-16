/**
 * @kliko/mijnafvalhulp: an Effect-native SDK for Afvalhulp's public waste
 * calendar (`mijn.afvalhulp.nl`), and its `WasteCollector`s for `@kliko/core`.
 */
export { collectors, type Interface as MijnAfvalhulpInterface, MijnAfvalhulp, toCollector, toSchedules, toUnavailable } from "./Client.ts"
export * as MijnAfvalhulpConfig from "./Config.ts"
export * as Coverage from "./Coverage.ts"
export {
  isRetryable,
  isTransient,
  MAX_RETRY_AFTER,
  PostcodeNotServed,
  TransportError,
  type UpstreamError,
  UpstreamDecodeError,
  UpstreamHttpError
} from "./errors.ts"
export type { FindAddressesError, Found } from "./operations/findAddresses.ts"
export type { Entry, Listed, SchedulesError } from "./operations/schedules.ts"
export * as Page from "./schemas/Page.ts"
export * as Registry from "./Registry.ts"
export * as Retry from "./Retry.ts"
export * as AfvalhulpPickupType from "./schemas/PickupType.ts"
export * as Testing from "./Testing.ts"
export * as Wire from "./schemas/Wire.ts"
