/**
 * How the SDK talks to Afvalhulp. The host is fixed (see `HOST`); only the
 * user agent and the timeout can change.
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
export const HOST = "https://mijn.afvalhulp.nl"

export const DEFAULT_USER_AGENT = `kliko-mijnafvalhulp/${VERSION} (+https://github.com/nkootstra/kliko)`
export const DEFAULT_REQUEST_TIMEOUT: Duration.Duration = Duration.seconds(10)

export type Options = Upstream.ClientOptions

export const defaults: Options = {
  userAgent: DEFAULT_USER_AGENT,
  requestTimeout: DEFAULT_REQUEST_TIMEOUT
}

export class MijnAfvalhulpConfig extends Context.Service<MijnAfvalhulpConfig, Options>()("@kliko/mijnafvalhulp/MijnAfvalhulpConfig") {}

/** Fixed options, merged over {@link defaults}. */
export const layer = (options: Partial<Options> = {}): Layer.Layer<MijnAfvalhulpConfig> =>
  Layer.succeed(MijnAfvalhulpConfig, MijnAfvalhulpConfig.of({ ...defaults, ...options }))

/**
 * Reads `MIJNAFVALHULP_USER_AGENT` and `MIJNAFVALHULP_REQUEST_TIMEOUT` from the current
 * `ConfigProvider`, each falling back to its default. A value that is set but
 * malformed fails the layer with a `ConfigError`. No credential is needed:
 * the SDK uses the public calendar behind Afvalhulp's own site.
 */
export const layerConfig: Layer.Layer<MijnAfvalhulpConfig, Config.ConfigError> = Layer.effect(
  MijnAfvalhulpConfig,
  Effect.gen(function*() {
    const { userAgent, requestTimeout } = yield* Upstream.clientConfig("MIJNAFVALHULP", defaults)
    return MijnAfvalhulpConfig.of({ userAgent, requestTimeout })
  })
)
