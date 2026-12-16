/**
 * @kliko/burgerportaal: an Effect-native SDK for 21south's BurgerPortaal data
 * API (the calendars behind the BurgerPortaal apps and portal), and the
 * `WasteCollector`s on it, one per organisation, for `@kliko/core`.
 */
export {
  Burgerportaal,
  collectors,
  collectorsOf,
  collectorsUnless,
  type Interface as BurgerportaalInterface,
  NOT_CONFIGURED,
  toCollector,
  toSchedules,
  toUnavailable
} from "./Client.ts"
export * as Coverage from "./Coverage.ts"
export {
  type BurgerportaalError,
  isRetryable,
  isTransient,
  MAX_RETRY_AFTER,
  NotConfigured,
  TransportError,
  type UpstreamError,
  UpstreamDecodeError,
  UpstreamHttpError
} from "./errors.ts"
export type { CalendarError, Listed } from "./operations/calendar.ts"
export type { FindAddressesError, Found } from "./operations/findAddresses.ts"
export * as BurgerportaalConfig from "./Config.ts"
export * as BurgerportaalPickupType from "./schemas/PickupType.ts"
export * as Registry from "./Registry.ts"
export * as Retry from "./Retry.ts"
export * as Testing from "./Testing.ts"
export * as Wire from "./schemas/Wire.ts"
