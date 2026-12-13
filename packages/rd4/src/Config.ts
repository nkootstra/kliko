/**
 * How the SDK talks to Rd4. The host is fixed (see `HOST`); only the user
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
export const HOST = "https://data.rd4.nl"

/** The API's path prefix on {@link HOST}. */
export const BASE_PATH = "/api/v1"

export const DEFAULT_USER_AGENT = `kliko-rd4/${VERSION} (+https://github.com/nkootstra/kliko)`
export const DEFAULT_REQUEST_TIMEOUT: Duration.Duration = Duration.seconds(10)

export interface Options {
  /** Sent on every request, so Rd4 can tell who is calling. */
  readonly userAgent: string
  /** Per attempt; retries get their own timeout. */
  readonly requestTimeout: Duration.Duration
}

export const defaults: Options = {
  userAgent: DEFAULT_USER_AGENT,
  requestTimeout: DEFAULT_REQUEST_TIMEOUT
}

export class Rd4Config extends Context.Service<Rd4Config, Options>()("@kliko/rd4/Rd4Config") {}

/** Fixed options, merged over {@link defaults}. */
export const layer = (options: Partial<Options> = {}): Layer.Layer<Rd4Config> =>
  Layer.succeed(Rd4Config, Rd4Config.of({ ...defaults, ...options }))

/**
 * Reads `RD4_USER_AGENT` and `RD4_REQUEST_TIMEOUT` from the current
 * `ConfigProvider`, each falling back to its default. A value that is set but
 * malformed fails the layer with a `ConfigError`. No credential is needed:
 * the SDK uses the public calendar API behind Rd4's own calendar page, which
 * asks only for a postcode and house number (never a waste card number).
 */
export const layerConfig: Layer.Layer<Rd4Config, Config.ConfigError> = Layer.effect(
  Rd4Config,
  Effect.gen(function*() {
    const userAgent = yield* Config.NonEmptyString("RD4_USER_AGENT").pipe(Config.withDefault(DEFAULT_USER_AGENT))
    const requestTimeout = yield* Config.Duration("RD4_REQUEST_TIMEOUT").pipe(Config.withDefault(DEFAULT_REQUEST_TIMEOUT))
    return Rd4Config.of({ userAgent, requestTimeout })
  })
)
