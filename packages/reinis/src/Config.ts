/**
 * How the SDK talks to Reinis. The host and the address form's action id are
 * fixed (see `HOST`, `ACTION_ID`); only the user agent and the timeout can
 * change.
 */
import * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

/** The SDK version, sent in the `User-Agent`. */
export const VERSION = "0.1.0"

/** The only host the SDK talks to. Never taken from a caller or a response. */
export const HOST = "https://reinis.nl"

/**
 * The id of the address form's server action (`ensureAnonSessionAction`) on
 * Reinis's site, as its own page sends it in the `Next-Action` header. It is
 * part of the site's build: when Reinis deploys a change to the form, the site
 * answers 409 with `x-nextjs-action-not-found`, the SDK fails with an upstream
 * error (never "not found"), and the nightly live check fails until this is
 * updated (see `.github/live-check.md`). Read from the site's own script on
 * 14 December 2026.
 */
export const ACTION_ID = "40e9e910c92ad2df3a6e7323c73dc0a3658eb0fb12"

export const DEFAULT_USER_AGENT = `kliko-reinis/${VERSION} (+https://github.com/nkootstra/kliko)`

/** Reinis answered within a second in December 2026; this leaves room without hanging a question. */
export const DEFAULT_REQUEST_TIMEOUT: Duration.Duration = Duration.seconds(10)

export interface Options {
  /** Sent on every request, so Reinis can tell who is calling. */
  readonly userAgent: string
  /** Per attempt; retries get their own timeout. */
  readonly requestTimeout: Duration.Duration
}

export const defaults: Options = {
  userAgent: DEFAULT_USER_AGENT,
  requestTimeout: DEFAULT_REQUEST_TIMEOUT
}

export class ReinisConfig extends Context.Service<ReinisConfig, Options>()("@kliko/reinis/ReinisConfig") {}

/** Fixed options, merged over {@link defaults}. */
export const layer = (options: Partial<Options> = {}): Layer.Layer<ReinisConfig> =>
  Layer.succeed(ReinisConfig, ReinisConfig.of({ ...defaults, ...options }))

/**
 * Reads `REINIS_USER_AGENT` and `REINIS_REQUEST_TIMEOUT` from the current
 * `ConfigProvider`, each falling back to its default. A value that is set but
 * malformed fails the layer with a `ConfigError`. No credential is needed:
 * the SDK opens the same anonymous session Reinis's own calendar page opens.
 */
export const layerConfig: Layer.Layer<ReinisConfig, Config.ConfigError> = Layer.effect(
  ReinisConfig,
  Effect.gen(function*() {
    const userAgent = yield* Config.NonEmptyString("REINIS_USER_AGENT").pipe(Config.withDefault(DEFAULT_USER_AGENT))
    const requestTimeout = yield* Config.Duration("REINIS_REQUEST_TIMEOUT").pipe(Config.withDefault(DEFAULT_REQUEST_TIMEOUT))
    return ReinisConfig.of({ userAgent, requestTimeout })
  })
)
