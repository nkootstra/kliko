/**
 * How the SDK talks to the municipalities' calendar sites. Each source's host
 * is fixed in the registry (see `Registry.ts`); only the user agent and the
 * timeout can change.
 */
import * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

/** The SDK version, sent in the `User-Agent`. */
export const VERSION = "0.1.0"

export const DEFAULT_USER_AGENT = `kliko-icalendar/${VERSION} (+https://github.com/nkootstra/kliko)`
export const DEFAULT_REQUEST_TIMEOUT: Duration.Duration = Duration.seconds(10)

export interface Options {
  /** Sent on every request, so the municipality can tell who is calling. */
  readonly userAgent: string
  /** Per attempt; retries get their own timeout. */
  readonly requestTimeout: Duration.Duration
}

export const defaults: Options = {
  userAgent: DEFAULT_USER_AGENT,
  requestTimeout: DEFAULT_REQUEST_TIMEOUT
}

export class ICalendarConfig extends Context.Service<ICalendarConfig, Options>()("@kliko/icalendar/ICalendarConfig") {}

/** Fixed options, merged over {@link defaults}. */
export const layer = (options: Partial<Options> = {}): Layer.Layer<ICalendarConfig> =>
  Layer.succeed(ICalendarConfig, ICalendarConfig.of({ ...defaults, ...options }))

/**
 * Reads `ICALENDAR_USER_AGENT` and `ICALENDAR_REQUEST_TIMEOUT` from the current
 * `ConfigProvider`, each falling back to its default. A value that is set but
 * malformed fails the layer with a `ConfigError`. No credential is needed: the
 * municipality's own calendar page asks only for a postcode and house number.
 */
export const layerConfig: Layer.Layer<ICalendarConfig, Config.ConfigError> = Layer.effect(
  ICalendarConfig,
  Effect.gen(function*() {
    const userAgent = yield* Config.NonEmptyString("ICALENDAR_USER_AGENT").pipe(Config.withDefault(DEFAULT_USER_AGENT))
    const requestTimeout = yield* Config.Duration("ICALENDAR_REQUEST_TIMEOUT").pipe(Config.withDefault(DEFAULT_REQUEST_TIMEOUT))
    return ICalendarConfig.of({ userAgent, requestTimeout })
  })
)
