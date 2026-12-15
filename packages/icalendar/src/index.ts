/**
 * @kliko/icalendar: an Effect-native SDK for waste calendars municipalities
 * publish themselves as iCalendar files per address and year (Borsele), the
 * `WasteCollector`s on it for `@kliko/core`, and the strict iCalendar reader
 * it uses (`Ics`), for any provider that reads `.ics` files.
 */
export { collectors, ICalendar, type Interface as ICalendarInterface, toCollector, toSchedules, toUnavailable } from "./Client.ts"
export * as Coverage from "./Coverage.ts"
export * as ICalendarConfig from "./Config.ts"
export * as ICalendarPickupType from "./schemas/PickupType.ts"
export {
  isRetryable,
  isTransient,
  MAX_RETRY_AFTER,
  TransportError,
  type UpstreamError,
  UpstreamDecodeError,
  UpstreamHttpError
} from "./errors.ts"
export * as Ics from "./Ics.ts"
export type { CalendarError, Entry } from "./operations/calendar.ts"
export type { FindAddressesError } from "./operations/findAddresses.ts"
export * as Page from "./schemas/Page.ts"
export * as Registry from "./Registry.ts"
export * as Retry from "./Retry.ts"
export * as Testing from "./Testing.ts"
