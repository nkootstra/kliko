/**
 * How the SDK talks to MijnAfvalwijzer. The host is fixed (see `HOST`); only
 * the user agent, the timeout and the most it reads of a page can change.
 */
import * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

/** The SDK version, sent in the `User-Agent`. */
export const VERSION = "0.1.0"

/** The only host the SDK talks to. Never taken from a caller or a response. */
export const HOST = "https://www.mijnafvalwijzer.nl"

export const DEFAULT_USER_AGENT = `kliko-mijnafvalwijzer/${VERSION} (+https://github.com/nkootstra/kliko)`
export const DEFAULT_REQUEST_TIMEOUT: Duration.Duration = Duration.seconds(10)
/**
 * The most of a page the SDK reads. A page runs to several megabytes, but its
 * calendar ends within the first ~650 KB (December 2026); the SDK stops
 * reading as soon as the calendar ends, and otherwise here. A year section
 * cut off by the cap fails to decode: never a calendar cut short.
 */
export const DEFAULT_MAX_BYTES = 2_000_000

export interface Options {
  /** Sent on every request, so MijnAfvalwijzer can tell who is calling. */
  readonly userAgent: string
  /** Per attempt; retries get their own timeout. */
  readonly requestTimeout: Duration.Duration
  /** See {@link DEFAULT_MAX_BYTES}. */
  readonly maxBytes: number
}

export const defaults: Options = {
  userAgent: DEFAULT_USER_AGENT,
  requestTimeout: DEFAULT_REQUEST_TIMEOUT,
  maxBytes: DEFAULT_MAX_BYTES
}

export class MijnAfvalwijzerConfig
  extends Context.Service<MijnAfvalwijzerConfig, Options>()("@kliko/mijnafvalwijzer/MijnAfvalwijzerConfig")
{}

/** Fixed options, merged over {@link defaults}. */
export const layer = (options: Partial<Options> = {}): Layer.Layer<MijnAfvalwijzerConfig> =>
  Layer.succeed(MijnAfvalwijzerConfig, MijnAfvalwijzerConfig.of({ ...defaults, ...options }))

/**
 * Reads `MIJNAFVALWIJZER_USER_AGENT` and `MIJNAFVALWIJZER_REQUEST_TIMEOUT` from
 * the current `ConfigProvider`, each falling back to its default. A value that
 * is set but malformed fails the layer with a `ConfigError`. No credential is
 * needed: the SDK reads the public calendar pages.
 */
export const layerConfig: Layer.Layer<MijnAfvalwijzerConfig, Config.ConfigError> = Layer.effect(
  MijnAfvalwijzerConfig,
  Effect.gen(function*() {
    const userAgent = yield* Config.NonEmptyString("MIJNAFVALWIJZER_USER_AGENT").pipe(
      Config.withDefault(DEFAULT_USER_AGENT)
    )
    const requestTimeout = yield* Config.Duration("MIJNAFVALWIJZER_REQUEST_TIMEOUT").pipe(
      Config.withDefault(DEFAULT_REQUEST_TIMEOUT)
    )
    return MijnAfvalwijzerConfig.of({ userAgent, requestTimeout, maxBytes: DEFAULT_MAX_BYTES })
  })
)
