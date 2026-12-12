/**
 * @kliko/opzet: an Effect-native SDK for the Opzet waste calendar API, which
 * many Dutch collectors and municipalities run on their own hosts, and one
 * `WasteCollector` per deployment in its registry for `@kliko/core`.
 */
export {
  collectors,
  collectorsFor,
  type DeploymentApi,
  type Interface as OpzetInterface,
  Opzet,
  toCollector,
  toUnavailable
} from "./Client.ts"
export * as OpzetConfig from "./Config.ts"
export * as Coverage from "./Coverage.ts"
export * as Deployment from "./Deployment.ts"
export {
  isRetryable,
  isTransient,
  MAX_RETRY_AFTER,
  TransportError,
  type UpstreamError,
  UpstreamDecodeError,
  UpstreamHttpError
} from "./errors.ts"
export type { FindAddressesError } from "./operations/findAddresses.ts"
export type { SchedulesError } from "./operations/schedules.ts"
export * as Retry from "./Retry.ts"
export * as OpzetPickupType from "./schemas/PickupType.ts"
export * as Testing from "./Testing.ts"
