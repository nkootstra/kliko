/**
 * How the SDK talks to BurgerPortaal. The hosts are fixed (see `API_HOST`,
 * `SIGN_UP_HOST`, `TOKEN_HOST`); only the user agent, the timeout and the API
 * key can change.
 *
 * The API key is the one 21south's own BurgerPortaal apps use to sign in to
 * their Firebase project anonymously. Kliko uses it with the owner's
 * permission, under conditions (see `VERIFICATION.md`): it is never in the
 * repository, it is read from `BURGERPORTAAL_API_KEY` as a `Redacted` value,
 * sent only to Google's sign-in hosts as `X-Goog-Api-Key` (never in a URL), and
 * never logged. Without it the platform is switched off: its municipalities
 * are answered as not covered, never as an error (see `Client.ts`).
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

/** BurgerPortaal's data API (Google Cloud Functions). Never taken from a caller or a response. */
export const API_HOST = "https://europe-west3-burgerportaal-production.cloudfunctions.net"

/** Where an anonymous Firebase account is created (Google Identity Toolkit). */
export const SIGN_UP_HOST = "https://identitytoolkit.googleapis.com"

/** Where a refresh token is exchanged for a new ID token (Google Secure Token). */
export const TOKEN_HOST = "https://securetoken.googleapis.com"

export const DEFAULT_USER_AGENT = `kliko-burgerportaal/${VERSION} (+https://github.com/nkootstra/kliko)`

/** BurgerPortaal answered within a second in December 2026; this leaves room without hanging a question. */
export const DEFAULT_REQUEST_TIMEOUT: Duration.Duration = Duration.seconds(10)

export interface Options extends Upstream.ClientOptions {
  /** The Firebase Web API key, sent only to the sign-in hosts. None: the platform is switched off. */
  readonly apiKey: Option.Option<Redacted.Redacted<string>>
}

export const defaults: Options = {
  userAgent: DEFAULT_USER_AGENT,
  requestTimeout: DEFAULT_REQUEST_TIMEOUT,
  apiKey: Option.none()
}

export class BurgerportaalConfig extends Context.Service<BurgerportaalConfig, Options>()(
  "@kliko/burgerportaal/BurgerportaalConfig"
) {}

/** Fixed options, merged over {@link defaults}. */
export const layer = (options: Partial<Options> = {}): Layer.Layer<BurgerportaalConfig> =>
  Layer.succeed(BurgerportaalConfig, BurgerportaalConfig.of({ ...defaults, ...options }))

/**
 * The API key from `BURGERPORTAAL_API_KEY`. Blank counts as unset: CI passes an
 * unset secret through as an empty string, and that switches the platform off.
 */
export const apiKey: Config.Config<Option.Option<Redacted.Redacted<string>>> = Config.option(
  Config.String("BURGERPORTAAL_API_KEY")
).pipe(
  Config.map((value) => Option.map(Option.filter(Option.map(value, (s) => s.trim()), (s) => s.length > 0), Redacted.make))
)

/**
 * Reads `BURGERPORTAAL_API_KEY`, `BURGERPORTAAL_USER_AGENT` and
 * `BURGERPORTAAL_REQUEST_TIMEOUT` from the current `ConfigProvider`, each
 * falling back to its default. A value that is set but malformed fails the
 * layer with a `ConfigError`.
 */
export const layerConfig: Layer.Layer<BurgerportaalConfig, Config.ConfigError> = Layer.effect(
  BurgerportaalConfig,
  Effect.gen(function*() {
    const { userAgent, requestTimeout } = yield* Upstream.clientConfig("BURGERPORTAAL", defaults)
    return BurgerportaalConfig.of({ userAgent, requestTimeout, apiKey: yield* apiKey })
  })
)
