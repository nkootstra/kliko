/**
 * @kliko/mijnafvalwijzer: an Effect-native SDK for the public MijnAfvalwijzer
 * calendar pages that many Dutch municipalities share, and one
 * `WasteCollector` per entry in its registry for `@kliko/core`.
 */
export {
  collectors,
  collectorsFor,
  type EntryApi,
  type Interface as MijnAfvalwijzerInterface,
  MijnAfvalwijzer,
  PAGE_TTL,
  toCollector,
  toUnavailable
} from "./Client.ts"
export * as MijnAfvalwijzerConfig from "./Config.ts"
export * as Coverage from "./Coverage.ts"
export {
  isRetryable,
  isTransient,
  PageNotFound,
  MAX_RETRY_AFTER,
  TransportError,
  type UpstreamError,
  UpstreamDecodeError,
  UpstreamHttpError
} from "./errors.ts"
export type { FindAddressesError } from "./operations/findAddresses.ts"
export type { SchedulesError } from "./operations/schedules.ts"
export * as Registry from "./Registry.ts"
export * as Retry from "./Retry.ts"
export * as Page from "./schemas/Page.ts"
export * as MawPickupType from "./schemas/PickupType.ts"
export * as Testing from "./Testing.ts"
