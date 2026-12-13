/**
 * @kliko/deafvalapp: an Effect-native SDK for DeAfvalApp's calendar data
 * service (Certus.biz), and the `WasteCollector`s on it (Blink in Helmond,
 * Land van Cuijk, Boekel) for `@kliko/core`.
 */
export { collectors, DeAfvalApp, type Interface as DeAfvalAppInterface, toCollector, toSchedules, toUnavailable } from "./Client.ts"
export * as Coverage from "./Coverage.ts"
export * as DeAfvalAppConfig from "./Config.ts"
export * as DeAfvalAppPickupType from "./schemas/PickupType.ts"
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
export * as Registry from "./Registry.ts"
export * as Retry from "./Retry.ts"
export * as Testing from "./Testing.ts"
export * as Wire from "./schemas/Wire.ts"
