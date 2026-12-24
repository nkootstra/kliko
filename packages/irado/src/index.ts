/**
 * @kliko/irado: an Effect-native SDK for Irado's public waste calendar (the
 * `wsa/v1` namespace on irado.nl), and the `WasteCollector`s on it (Irado in
 * Schiedam, Vlaardingen and Capelle aan den IJssel) for `@kliko/core`.
 */
export { collectors, type Interface as IradoInterface, Irado, toCollector, toSchedules, toUnavailable } from "./Client.ts"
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
export * as IradoConfig from "./Config.ts"
export * as IradoPickupType from "./schemas/PickupType.ts"
export * as Registry from "./Registry.ts"
export * as Retry from "./Retry.ts"
export * as Testing from "./Testing.ts"
export * as Wire from "./schemas/Wire.ts"
