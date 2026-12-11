/**
 * @kliko/twentemilieu: an Effect-native SDK for the Twente Milieu (Ximmio)
 * waste collection API, and its `WasteCollector` for `@kliko/core`.
 */
export {
  collector,
  COLLECTOR_ID,
  COLLECTOR_NAME,
  type Interface as TwenteMilieuInterface,
  toUnavailable,
  TwenteMilieu
} from "./Client.ts"
export * as TwenteMilieuConfig from "./Config.ts"
export {
  describeMessageCode,
  isTransient,
  TransportError,
  type UpstreamError,
  UpstreamDecodeError,
  UpstreamHttpError,
  UpstreamRejected
} from "./errors.ts"
export type { FetchAddressError } from "./operations/fetchAddress.ts"
export type { CalendarQuery, GetCalendarError } from "./operations/getCalendar.ts"
export * as Retry from "./Retry.ts"
export * as XimmioPickupType from "./schemas/PickupType.ts"
export * as Testing from "./Testing.ts"
