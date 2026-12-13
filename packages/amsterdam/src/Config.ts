/**
 * How the SDK talks to Amsterdam's data API. The host and table are fixed
 * (see `HOST` and `TABLE`); the user agent, the timeout and the API key can
 * change.
 *
 * The API key is optional. Amsterdam's Afvalwijzer table is open data
 * ("Autorisatie: Geen; dit is openbare data"), and the key only registers
 * who uses the API; Amsterdam has announced that keys will become mandatory
 * on a date it has not set. Without a key the SDK sends no `X-Api-Key`
 * header at all: a refused key turns a working request into an error, so a
 * blank or missing key must never be sent. Apply for a key at
 * https://keys.api.data.amsterdam.nl/clients/v1/register/.
 */
import * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"

/** The SDK version, sent in the `User-Agent`. */
export const VERSION = "0.1.0"

/** The only host the SDK talks to. Never taken from a caller or a response. */
export const HOST = "https://api.data.amsterdam.nl"

/** The production Afvalwijzer table (never `acc_afvalwijzer`, the acceptance copy). */
export const TABLE = "/v1/afvalwijzer/afvalwijzer/"

export const DEFAULT_USER_AGENT = `kliko-amsterdam/${VERSION} (+https://github.com/nkootstra/kliko)`
export const DEFAULT_REQUEST_TIMEOUT: Duration.Duration = Duration.seconds(10)

export interface Options {
  /** Sent on every request, so Amsterdam can tell who is calling. */
  readonly userAgent: string
  /** Per attempt; retries get their own timeout. */
  readonly requestTimeout: Duration.Duration
  /** Sent as `X-Api-Key` when present; never logged. */
  readonly apiKey: Option.Option<Redacted.Redacted<string>>
}

export const defaults: Options = {
  userAgent: DEFAULT_USER_AGENT,
  requestTimeout: DEFAULT_REQUEST_TIMEOUT,
  apiKey: Option.none()
}

export class AmsterdamConfig extends Context.Service<AmsterdamConfig, Options>()("@kliko/amsterdam/AmsterdamConfig") {}

/** Fixed options, merged over {@link defaults}. */
export const layer = (options: Partial<Options> = {}): Layer.Layer<AmsterdamConfig> =>
  Layer.succeed(AmsterdamConfig, AmsterdamConfig.of({ ...defaults, ...options }))

/**
 * The API key from `AMSTERDAM_API_KEY`. Blank counts as unset: CI passes an
 * unset secret through as an empty string, and that must not be sent.
 */
export const apiKey: Config.Config<Option.Option<Redacted.Redacted<string>>> = Config.option(
  Config.String("AMSTERDAM_API_KEY")
).pipe(
  Config.map((value) =>
    Option.map(Option.filter(Option.map(value, (s) => s.trim()), (s) => s.length > 0), Redacted.make)
  )
)

/**
 * Reads `AMSTERDAM_USER_AGENT`, `AMSTERDAM_REQUEST_TIMEOUT` and
 * `AMSTERDAM_API_KEY` from the current `ConfigProvider`, each falling back to
 * its default (no key). A value that is set but malformed fails the layer
 * with a `ConfigError`.
 */
export const layerConfig: Layer.Layer<AmsterdamConfig, Config.ConfigError> = Layer.effect(
  AmsterdamConfig,
  Effect.gen(function*() {
    const userAgent = yield* Config.NonEmptyString("AMSTERDAM_USER_AGENT").pipe(Config.withDefault(DEFAULT_USER_AGENT))
    const requestTimeout = yield* Config.Duration("AMSTERDAM_REQUEST_TIMEOUT").pipe(
      Config.withDefault(DEFAULT_REQUEST_TIMEOUT)
    )
    return AmsterdamConfig.of({ userAgent, requestTimeout, apiKey: yield* apiKey })
  })
)
