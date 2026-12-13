/**
 * How the SDK talks to DeAfvalApp. The host is fixed (see `HOST`); only the user
 * agent and the timeout can change.
 */
import * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

/** The SDK version, sent in the `User-Agent`. */
export const VERSION = "0.1.0"

/** The only host the SDK talks to. Never taken from a caller or a response. */
export const HOST = "https://dataservice.deafvalapp.nl"

/** The data service on {@link HOST}: one servlet, which DeAfvalApp's apps call with a `service` parameter. */
export const SERVLET_PATH = "/dataservice/DataServiceServlet"

export const DEFAULT_USER_AGENT = `kliko-deafvalapp/${VERSION} (+https://github.com/nkootstra/kliko)`
export const DEFAULT_REQUEST_TIMEOUT: Duration.Duration = Duration.seconds(10)

export interface Options {
  /** Sent on every request, so DeAfvalApp can tell who is calling. */
  readonly userAgent: string
  /** Per attempt; retries get their own timeout. */
  readonly requestTimeout: Duration.Duration
}

export const defaults: Options = {
  userAgent: DEFAULT_USER_AGENT,
  requestTimeout: DEFAULT_REQUEST_TIMEOUT
}

export class DeAfvalAppConfig extends Context.Service<DeAfvalAppConfig, Options>()("@kliko/deafvalapp/DeAfvalAppConfig") {}

/** Fixed options, merged over {@link defaults}. */
export const layer = (options: Partial<Options> = {}): Layer.Layer<DeAfvalAppConfig> =>
  Layer.succeed(DeAfvalAppConfig, DeAfvalAppConfig.of({ ...defaults, ...options }))

/**
 * Reads `DEAFVALAPP_USER_AGENT` and `DEAFVALAPP_REQUEST_TIMEOUT` from the current
 * `ConfigProvider`, each falling back to its default. A value that is set but
 * malformed fails the layer with a `ConfigError`. No credential is needed:
 * the SDK uses the data service behind DeAfvalApp's own apps, which asks
 * only for a postcode and house number (never an account or waste card).
 */
export const layerConfig: Layer.Layer<DeAfvalAppConfig, Config.ConfigError> = Layer.effect(
  DeAfvalAppConfig,
  Effect.gen(function*() {
    const userAgent = yield* Config.NonEmptyString("DEAFVALAPP_USER_AGENT").pipe(Config.withDefault(DEFAULT_USER_AGENT))
    const requestTimeout = yield* Config.Duration("DEAFVALAPP_REQUEST_TIMEOUT").pipe(Config.withDefault(DEFAULT_REQUEST_TIMEOUT))
    return DeAfvalAppConfig.of({ userAgent, requestTimeout })
  })
)
