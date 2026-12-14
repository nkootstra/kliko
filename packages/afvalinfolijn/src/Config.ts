/**
 * How the SDK talks to Afvalinfolijn. The host is fixed (see `HOST`); only the
 * user agent and the timeout can change.
 */
import * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

/** The SDK version, sent in the `User-Agent`. */
export const VERSION = "0.1.0"

/** The only host the SDK talks to. Never taken from a caller or a response. */
export const HOST = "https://api.afvalinfolijn.nl"

export const DEFAULT_USER_AGENT = `kliko-afvalinfolijn/${VERSION} (+https://github.com/nkootstra/kliko)`
export const DEFAULT_REQUEST_TIMEOUT: Duration.Duration = Duration.seconds(10)

export interface Options {
  /** Sent on every request, so GSD can tell who is calling. */
  readonly userAgent: string
  /** Per attempt; retries get their own timeout. */
  readonly requestTimeout: Duration.Duration
}

export const defaults: Options = {
  userAgent: DEFAULT_USER_AGENT,
  requestTimeout: DEFAULT_REQUEST_TIMEOUT
}

export class AfvalinfolijnConfig extends Context.Service<AfvalinfolijnConfig, Options>()("@kliko/afvalinfolijn/AfvalinfolijnConfig") {}

/** Fixed options, merged over {@link defaults}. */
export const layer = (options: Partial<Options> = {}): Layer.Layer<AfvalinfolijnConfig> =>
  Layer.succeed(AfvalinfolijnConfig, AfvalinfolijnConfig.of({ ...defaults, ...options }))

/**
 * Reads `AFVALINFOLIJN_USER_AGENT` and `AFVALINFOLIJN_REQUEST_TIMEOUT` from the
 * current `ConfigProvider`, each falling back to its default. A value that is
 * set but malformed fails the layer with a `ConfigError`. No credential is
 * needed: the API behind the Afvalinfolijn and Afvalinzicht apps asks only for
 * a postcode and house number (never an account or password).
 */
export const layerConfig: Layer.Layer<AfvalinfolijnConfig, Config.ConfigError> = Layer.effect(
  AfvalinfolijnConfig,
  Effect.gen(function*() {
    const userAgent = yield* Config.NonEmptyString("AFVALINFOLIJN_USER_AGENT").pipe(Config.withDefault(DEFAULT_USER_AGENT))
    const requestTimeout = yield* Config.Duration("AFVALINFOLIJN_REQUEST_TIMEOUT").pipe(Config.withDefault(DEFAULT_REQUEST_TIMEOUT))
    return AfvalinfolijnConfig.of({ userAgent, requestTimeout })
  })
)
