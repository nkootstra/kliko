/**
 * Where and how the SDK talks to Ximmio.
 *
 * `companyCode` and `baseUrl` are the seam for other Ximmio municipalities:
 * the API shape is shared, only these change.
 */
import * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

/** The SDK version, sent in the `User-Agent`. */
export const VERSION = "0.1.0"

export const DEFAULT_BASE_URL = "https://twentemilieuapi.ximmio.com/api"
/** Twente Milieu's company code at Ximmio. */
export const DEFAULT_COMPANY_CODE = "8d97bb56-5afd-4cbc-a651-b4f7314264b4"
export const DEFAULT_USER_AGENT = `kliko-twentemilieu/${VERSION} (+https://github.com/nkootstra/kliko)`
export const DEFAULT_REQUEST_TIMEOUT: Duration.Duration = Duration.seconds(10)

export interface Options {
  /** API root without a trailing slash. */
  readonly baseUrl: string
  readonly companyCode: string
  /** Sent on every request, so Ximmio can tell who is calling. */
  readonly userAgent: string
  /** Per attempt; retries get their own timeout. */
  readonly requestTimeout: Duration.Duration
}

export const defaults: Options = {
  baseUrl: DEFAULT_BASE_URL,
  companyCode: DEFAULT_COMPANY_CODE,
  userAgent: DEFAULT_USER_AGENT,
  requestTimeout: DEFAULT_REQUEST_TIMEOUT
}

export class TwenteMilieuConfig extends Context.Service<TwenteMilieuConfig, Options>()(
  "@kliko/twentemilieu/TwenteMilieuConfig"
) {}

const BaseUrl = Schema.String.check(
  Schema.isPattern(/^https?:\/\/[^\s]+[^/\s]$/, { expected: "an http(s) URL without a trailing slash" })
)
const CompanyCode = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, { expected: "a UUID" })
)

/** Fixed options, merged over {@link defaults}. */
export const layer = (options: Partial<Options> = {}): Layer.Layer<TwenteMilieuConfig> =>
  Layer.succeed(TwenteMilieuConfig, TwenteMilieuConfig.of({ ...defaults, ...options }))

/**
 * Reads `TWENTEMILIEU_BASE_URL`, `TWENTEMILIEU_COMPANY_CODE`,
 * `TWENTEMILIEU_USER_AGENT` and `TWENTEMILIEU_REQUEST_TIMEOUT` from the
 * current `ConfigProvider`, each falling back to its default. A value that is
 * set but malformed fails the layer with a `ConfigError`.
 */
export const layerConfig: Layer.Layer<TwenteMilieuConfig, Config.ConfigError> = Layer.effect(
  TwenteMilieuConfig,
  Effect.gen(function*() {
    const baseUrl = yield* Config.schema(BaseUrl, "TWENTEMILIEU_BASE_URL").pipe(Config.withDefault(DEFAULT_BASE_URL))
    const companyCode = yield* Config.schema(CompanyCode, "TWENTEMILIEU_COMPANY_CODE").pipe(
      Config.withDefault(DEFAULT_COMPANY_CODE)
    )
    const userAgent = yield* Config.NonEmptyString("TWENTEMILIEU_USER_AGENT").pipe(Config.withDefault(DEFAULT_USER_AGENT))
    const requestTimeout = yield* Config.Duration("TWENTEMILIEU_REQUEST_TIMEOUT").pipe(
      Config.withDefault(DEFAULT_REQUEST_TIMEOUT)
    )
    return TwenteMilieuConfig.of({ baseUrl, companyCode, userAgent, requestTimeout })
  })
)
