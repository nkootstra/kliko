/**
 * How the SDK talks to Ximmio, for every tenant. Which tenant (company code
 * and host) a call goes to is part of the call, from the registry in
 * `Tenant.ts`.
 */
import * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

/** The SDK version, sent in the `User-Agent`. */
export const VERSION = "0.2.0"

export const DEFAULT_USER_AGENT = `kliko-ximmio/${VERSION} (+https://github.com/nkootstra/kliko)`
export const DEFAULT_REQUEST_TIMEOUT: Duration.Duration = Duration.seconds(10)

export interface Options {
  /** Sent on every request, so Ximmio can tell who is calling. */
  readonly userAgent: string
  /** Per attempt; retries get their own timeout. */
  readonly requestTimeout: Duration.Duration
}

export const defaults: Options = {
  userAgent: DEFAULT_USER_AGENT,
  requestTimeout: DEFAULT_REQUEST_TIMEOUT
}

export class XimmioConfig extends Context.Service<XimmioConfig, Options>()("@kliko/ximmio/XimmioConfig") {}

/** Fixed options, merged over {@link defaults}. */
export const layer = (options: Partial<Options> = {}): Layer.Layer<XimmioConfig> =>
  Layer.succeed(XimmioConfig, XimmioConfig.of({ ...defaults, ...options }))

/**
 * Reads `XIMMIO_USER_AGENT` and `XIMMIO_REQUEST_TIMEOUT` from the current
 * `ConfigProvider`, each falling back to its default. A value that is set but
 * malformed fails the layer with a `ConfigError`.
 */
export const layerConfig: Layer.Layer<XimmioConfig, Config.ConfigError> = Layer.effect(
  XimmioConfig,
  Effect.gen(function*() {
    const userAgent = yield* Config.NonEmptyString("XIMMIO_USER_AGENT").pipe(Config.withDefault(DEFAULT_USER_AGENT))
    const requestTimeout = yield* Config.Duration("XIMMIO_REQUEST_TIMEOUT").pipe(
      Config.withDefault(DEFAULT_REQUEST_TIMEOUT)
    )
    return XimmioConfig.of({ userAgent, requestTimeout })
  })
)
