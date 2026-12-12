/**
 * How the SDK talks to Opzet, for every deployment. Which deployment (host) a
 * call goes to is part of the call, from the registry in `Deployment.ts`.
 */
import * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

/** The SDK version, sent in the `User-Agent`. */
export const VERSION = "0.1.0"

export const DEFAULT_USER_AGENT = `kliko-opzet/${VERSION} (+https://github.com/nkootstra/kliko)`
export const DEFAULT_REQUEST_TIMEOUT: Duration.Duration = Duration.seconds(10)

export interface Options {
  /** Sent on every request, so the collector can tell who is calling. */
  readonly userAgent: string
  /** Per attempt; retries get their own timeout. */
  readonly requestTimeout: Duration.Duration
}

export const defaults: Options = {
  userAgent: DEFAULT_USER_AGENT,
  requestTimeout: DEFAULT_REQUEST_TIMEOUT
}

export class OpzetConfig extends Context.Service<OpzetConfig, Options>()("@kliko/opzet/OpzetConfig") {}

/** Fixed options, merged over {@link defaults}. */
export const layer = (options: Partial<Options> = {}): Layer.Layer<OpzetConfig> =>
  Layer.succeed(OpzetConfig, OpzetConfig.of({ ...defaults, ...options }))

/**
 * Reads `OPZET_USER_AGENT` and `OPZET_REQUEST_TIMEOUT` from the current
 * `ConfigProvider`, each falling back to its default. A value that is set but
 * malformed fails the layer with a `ConfigError`.
 */
export const layerConfig: Layer.Layer<OpzetConfig, Config.ConfigError> = Layer.effect(
  OpzetConfig,
  Effect.gen(function*() {
    const userAgent = yield* Config.NonEmptyString("OPZET_USER_AGENT").pipe(Config.withDefault(DEFAULT_USER_AGENT))
    const requestTimeout = yield* Config.Duration("OPZET_REQUEST_TIMEOUT").pipe(
      Config.withDefault(DEFAULT_REQUEST_TIMEOUT)
    )
    return OpzetConfig.of({ userAgent, requestTimeout })
  })
)
