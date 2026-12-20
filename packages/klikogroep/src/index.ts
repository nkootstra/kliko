/**
 * @kliko/klikogroep: an Effect-native SDK for the waste calendar in Kliko
 * Groep's Container Manager residents' portals, and the `WasteCollector`s on
 * it (Maassluis, Oude IJsselstreek) for `@kliko/core`.
 */
export {
  collectors,
  type Deployment,
  type Interface as KlikoGroepInterface,
  KlikoGroep,
  toCollector,
  toSchedules,
  toUnavailable
} from "./Client.ts"
export * as Coverage from "./Coverage.ts"
export {
  isRetryable,
  isTransient,
  MAX_RETRY_AFTER,
  NoDays,
  NotPublished,
  TransportError,
  type UpstreamError,
  UpstreamDecodeError,
  UpstreamHttpError
} from "./errors.ts"
export * as KlikoGroepConfig from "./Config.ts"
export * as KlikoGroepPickupType from "./schemas/PickupType.ts"
export type { CalendarError } from "./operations/calendar.ts"
export type { FindAddressesError } from "./operations/findAddresses.ts"
export * as Registry from "./Registry.ts"
export * as Retry from "./Retry.ts"
export * as Testing from "./Testing.ts"
export * as Wire from "./schemas/Wire.ts"
