/**
 * How the SDK talks to Montferland's digital afvalwijzer. The host is fixed
 * ({@link HOST}); only the user agent and the timeout can change. The site
 * needs no key.
 */
import { Upstream } from "@kliko/core"
import type * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

/** The SDK version, sent in the `User-Agent`. */
export const VERSION = "0.1.0"

/** The Gemeente Montferland's digital afvalwijzer (GSD ICT-Services). Never taken from a caller or a response. */
export const HOST = "https://montferland.afvalwijzer.net"

export const DEFAULT_USER_AGENT = `kliko-montferland/${VERSION} (+https://github.com/nkootstra/kliko)`

/** The site answered within a second in December 2026; this leaves room without hanging a question. */
export const DEFAULT_REQUEST_TIMEOUT: Duration.Duration = Duration.seconds(10)

export type Options = Upstream.ClientOptions

export const defaults: Options = {
  userAgent: DEFAULT_USER_AGENT,
  requestTimeout: DEFAULT_REQUEST_TIMEOUT
}

export class MontferlandConfig extends Context.Service<MontferlandConfig, Options>()("@kliko/montferland/MontferlandConfig") {}

/** Fixed options, merged over {@link defaults}. */
export const layer = (options: Partial<Options> = {}): Layer.Layer<MontferlandConfig> =>
  Layer.succeed(MontferlandConfig, MontferlandConfig.of({ ...defaults, ...options }))

/**
 * Reads `MONTFERLAND_USER_AGENT` and `MONTFERLAND_REQUEST_TIMEOUT` from the
 * current `ConfigProvider`, each falling back to its default. A value that is
 * set but malformed fails the layer with a `ConfigError`.
 */
export const layerConfig: Layer.Layer<MontferlandConfig, Config.ConfigError> = Layer.effect(
  MontferlandConfig,
  Effect.map(Upstream.clientConfig("MONTFERLAND", defaults), (options) => MontferlandConfig.of(options))
)
