/**
 * How the SDK talks to Straatbeeld. Each deployment's host is fixed in the
 * registry (`Registry.ts`); only the user agent and the timeout can change.
 */
import { Upstream } from "@kliko/core"
import type * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

/** The SDK version, sent in the `User-Agent`. */
export const VERSION = "0.1.0"

/** The calendar endpoint on a deployment's API host, as Straatbeeld's own calendar page calls it. */
export const CALENDAR_PATH = "/v1/waste-calendar"

export const DEFAULT_USER_AGENT = `kliko-straatbeeld/${VERSION} (+https://github.com/nkootstra/kliko)`
export const DEFAULT_REQUEST_TIMEOUT: Duration.Duration = Duration.seconds(10)

export type Options = Upstream.ClientOptions

export const defaults: Options = {
  userAgent: DEFAULT_USER_AGENT,
  requestTimeout: DEFAULT_REQUEST_TIMEOUT
}

export class StraatbeeldConfig extends Context.Service<StraatbeeldConfig, Options>()("@kliko/straatbeeld/StraatbeeldConfig") {}

/** Fixed options, merged over {@link defaults}. */
export const layer = (options: Partial<Options> = {}): Layer.Layer<StraatbeeldConfig> =>
  Layer.succeed(StraatbeeldConfig, StraatbeeldConfig.of({ ...defaults, ...options }))

/**
 * Reads `STRAATBEELD_USER_AGENT` and `STRAATBEELD_REQUEST_TIMEOUT` from the
 * current `ConfigProvider`, each falling back to its default. A value that is
 * set but malformed fails the layer with a `ConfigError`. No credential is
 * needed: the calendar endpoint asks only for a postcode and house number.
 */
export const layerConfig: Layer.Layer<StraatbeeldConfig, Config.ConfigError> = Layer.effect(
  StraatbeeldConfig,
  Effect.gen(function*() {
    const { userAgent, requestTimeout } = yield* Upstream.clientConfig("STRAATBEELD", defaults)
    return StraatbeeldConfig.of({ userAgent, requestTimeout })
  })
)
