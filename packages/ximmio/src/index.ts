/**
 * @kliko/ximmio: an Effect-native SDK for the Ximmio waste collection API,
 * which many Dutch collectors share, and one `WasteCollector` per tenant in
 * its registry for `@kliko/core`.
 */
export {
  collectors,
  collectorsFor,
  EMPTY_SCHEDULE_FRESH,
  type Interface as XimmioInterface,
  type Target,
  type TenantApi,
  toCollector,
  toUnavailable,
  Ximmio
} from "./Client.ts"
export * as XimmioConfig from "./Config.ts"
export {
  describeMessageCode,
  isRetryable,
  isTransient,
  retryAfter,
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
export * as Coverage from "./Coverage.ts"
export * as Tenant from "./Tenant.ts"
export * as Testing from "./Testing.ts"
