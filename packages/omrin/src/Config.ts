/**
 * How the SDK talks to Omrin. The host is fixed (see `HOST`); only the user
 * agent and the timeout can change.
 */
import { Upstream } from "@kliko/core"
import * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

/** The SDK version, sent in the `User-Agent`. */
export const VERSION = "0.1.0"

/** The only host the SDK talks to. Never taken from a caller or a response. */
export const HOST = "https://www.omrin.nl"

/** The public calendar form on {@link HOST}: the page, the form's target, and the result after `?step=1`. */
export const CALENDAR_PATH = "/zelf-regelen/afvalkalender"

export const DEFAULT_USER_AGENT = `kliko-omrin/${VERSION} (+https://github.com/nkootstra/kliko)`
export const DEFAULT_REQUEST_TIMEOUT: Duration.Duration = Duration.seconds(10)

export type Options = Upstream.ClientOptions

export const defaults: Options = {
  userAgent: DEFAULT_USER_AGENT,
  requestTimeout: DEFAULT_REQUEST_TIMEOUT
}

export class OmrinConfig extends Context.Service<OmrinConfig, Options>()("@kliko/omrin/OmrinConfig") {}

/** Fixed options, merged over {@link defaults}. */
export const layer = (options: Partial<Options> = {}): Layer.Layer<OmrinConfig> =>
  Layer.succeed(OmrinConfig, OmrinConfig.of({ ...defaults, ...options }))

/**
 * Reads `OMRIN_USER_AGENT` and `OMRIN_REQUEST_TIMEOUT` from the current
 * `ConfigProvider`, each falling back to its default. A value that is set but
 * malformed fails the layer with a `ConfigError`. No credential is needed:
 * the SDK uses the public calendar form on Omrin's own site.
 */
export const layerConfig: Layer.Layer<OmrinConfig, Config.ConfigError> = Layer.effect(
  OmrinConfig,
  Effect.gen(function*() {
    const { userAgent, requestTimeout } = yield* Upstream.clientConfig("OMRIN", defaults)
    return OmrinConfig.of({ userAgent, requestTimeout })
  })
)
