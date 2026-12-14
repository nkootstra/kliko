/**
 * How the SDK talks to Irado. The host is fixed (see `HOST`); only the user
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
export const HOST = "https://www.irado.nl"

/** The public `wsa/v1` REST namespace on {@link HOST}. */
export const BASE_PATH = "/wp-json/wsa/v1"

export const DEFAULT_USER_AGENT = `kliko-irado/${VERSION} (+https://github.com/nkootstra/kliko)`

/** Irado took about two seconds per answer in December 2026; this leaves room without hanging a question. */
export const DEFAULT_REQUEST_TIMEOUT: Duration.Duration = Duration.seconds(15)

export interface Options {
  /** Sent on every request, so Irado can tell who is calling. */
  readonly userAgent: string
  /** Per attempt; retries get their own timeout. */
  readonly requestTimeout: Duration.Duration
}

export const defaults: Options = {
  userAgent: DEFAULT_USER_AGENT,
  requestTimeout: DEFAULT_REQUEST_TIMEOUT
}

export class IradoConfig extends Context.Service<IradoConfig, Options>()("@kliko/irado/IradoConfig") {}

/** Fixed options, merged over {@link defaults}. */
export const layer = (options: Partial<Options> = {}): Layer.Layer<IradoConfig> =>
  Layer.succeed(IradoConfig, IradoConfig.of({ ...defaults, ...options }))

/**
 * Reads `IRADO_USER_AGENT` and `IRADO_REQUEST_TIMEOUT` from the current
 * `ConfigProvider`, each falling back to its default. A value that is set but
 * malformed fails the layer with a `ConfigError`. No credential is needed:
 * Irado's public `wsa/v1` namespace asks only for a postcode and house number.
 */
export const layerConfig: Layer.Layer<IradoConfig, Config.ConfigError> = Layer.effect(
  IradoConfig,
  Effect.gen(function*() {
    const userAgent = yield* Config.NonEmptyString("IRADO_USER_AGENT").pipe(Config.withDefault(DEFAULT_USER_AGENT))
    const requestTimeout = yield* Config.Duration("IRADO_REQUEST_TIMEOUT").pipe(Config.withDefault(DEFAULT_REQUEST_TIMEOUT))
    return IradoConfig.of({ userAgent, requestTimeout })
  })
)
