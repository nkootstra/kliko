/**
 * How the SDK talks to the Montferland app API. The host is fixed
 * (`API_HOST`); only the user agent, the timeout and the API key can change.
 *
 * The API key is the token Gemeente Montferland's own app sends. Kliko uses
 * the API with written permission from Montferland/De Liemers (see
 * `VERIFICATION.md`): the key is never in the repository, it is read from
 * `MONTFERLAND_API_KEY` as a `Redacted` value, sent only to {@link API_HOST}
 * as the `authToken` header (never in a URL), and never logged. Without it the
 * platform is switched off: its municipalities are answered as not covered,
 * never as an error (see `Client.ts`).
 */
import { Upstream } from "@kliko/core"
import * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"

/** The SDK version, sent in the `User-Agent`. */
export const VERSION = "0.1.0"

/** The Montferland app's API (I-Pulse, on Azure App Service). Never taken from a caller or a response. */
export const API_HOST = "https://montferlandapp-api-prod.azurewebsites.net"

/** The calendar endpoint: `/{postcode}/{number}/{suffix}` follows, each part encoded. */
export const GARBAGE_PATH = "/api/v1/Garbage"

/** The header the key travels in, as the app sends it. */
export const KEY_HEADER = "authToken"

export const DEFAULT_USER_AGENT = `kliko-montferland/${VERSION} (+https://github.com/nkootstra/kliko)`

/** The API answered within a second in December 2026; this leaves room without hanging a question. */
export const DEFAULT_REQUEST_TIMEOUT: Duration.Duration = Duration.seconds(10)

export interface Options extends Upstream.ClientOptions {
  /** The app's token, sent only to {@link API_HOST}. None: the platform is switched off. */
  readonly apiKey: Option.Option<Redacted.Redacted<string>>
}

export const defaults: Options = {
  userAgent: DEFAULT_USER_AGENT,
  requestTimeout: DEFAULT_REQUEST_TIMEOUT,
  apiKey: Option.none()
}

export class MontferlandConfig extends Context.Service<MontferlandConfig, Options>()("@kliko/montferland/MontferlandConfig") {}

/** Fixed options, merged over {@link defaults}. */
export const layer = (options: Partial<Options> = {}): Layer.Layer<MontferlandConfig> =>
  Layer.succeed(MontferlandConfig, MontferlandConfig.of({ ...defaults, ...options }))

/**
 * The API key from `MONTFERLAND_API_KEY`. Blank counts as unset: CI passes an
 * unset secret through as an empty string, and that switches the platform off.
 */
export const apiKey: Config.Config<Option.Option<Redacted.Redacted<string>>> = Config.option(
  Config.String("MONTFERLAND_API_KEY")
).pipe(
  Config.map((value) => Option.map(Option.filter(Option.map(value, (s) => s.trim()), (s) => s.length > 0), Redacted.make))
)

/**
 * Reads `MONTFERLAND_API_KEY`, `MONTFERLAND_USER_AGENT` and
 * `MONTFERLAND_REQUEST_TIMEOUT` from the current `ConfigProvider`, each
 * falling back to its default. A value that is set but malformed fails the
 * layer with a `ConfigError`.
 */
export const layerConfig: Layer.Layer<MontferlandConfig, Config.ConfigError> = Layer.effect(
  MontferlandConfig,
  Effect.gen(function*() {
    const { userAgent, requestTimeout } = yield* Upstream.clientConfig("MONTFERLAND", defaults)
    return MontferlandConfig.of({ userAgent, requestTimeout, apiKey: yield* apiKey })
  })
)
