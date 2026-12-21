/**
 * How the SDK talks to Kliko Groep's Container Manager. Each portal's host and
 * client id are fixed in the registry (`Registry.ts`); only the user agent and
 * the timeout can change.
 */
import { Upstream } from "@kliko/core"
import type * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

/** The SDK version, sent in the `User-Agent`. */
export const VERSION = "0.1.0"

/**
 * The calendar route on a portal's host, followed by `/{clientId}/{postcode}/{number}`. It is not in the portal's
 * bundle: it is the route the Home Assistant afvalwijzer integration reads, keyed like the calendar subscription link
 * (`MyKliko/wasteCalendarICS/…`) the portal builds for a logged-in resident (see the README).
 */
export const CALENDAR_PATH = "/MyKliko/wasteCalendarJSON"

export const DEFAULT_USER_AGENT = `kliko-klikogroep/${VERSION} (+https://github.com/nkootstra/kliko)`
export const DEFAULT_REQUEST_TIMEOUT: Duration.Duration = Duration.seconds(10)

export type Options = Upstream.ClientOptions

export const defaults: Options = {
  userAgent: DEFAULT_USER_AGENT,
  requestTimeout: DEFAULT_REQUEST_TIMEOUT
}

export class KlikoGroepConfig extends Context.Service<KlikoGroepConfig, Options>()("@kliko/klikogroep/KlikoGroepConfig") {}

/** Fixed options, merged over {@link defaults}. */
export const layer = (options: Partial<Options> = {}): Layer.Layer<KlikoGroepConfig> =>
  Layer.succeed(KlikoGroepConfig, KlikoGroepConfig.of({ ...defaults, ...options }))

/**
 * Reads `KLIKOGROEP_USER_AGENT` and `KLIKOGROEP_REQUEST_TIMEOUT` from the
 * current `ConfigProvider`, each falling back to its default. A value that is
 * set but malformed fails the layer with a `ConfigError`. No credential is
 * needed: the calendar route asks only for the portal's client id, a postcode
 * and a house number, and no login.
 */
export const layerConfig: Layer.Layer<KlikoGroepConfig, Config.ConfigError> = Layer.effect(
  KlikoGroepConfig,
  Effect.gen(function*() {
    const { userAgent, requestTimeout } = yield* Upstream.clientConfig("KLIKOGROEP", defaults)
    return KlikoGroepConfig.of({ userAgent, requestTimeout })
  })
)
