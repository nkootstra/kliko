/**
 * The calendar the Worker answers from: every collector Kliko knows (see
 * Collectors.ts), less any platform switched off (KLIKO_DISABLED_PROVIDERS),
 * each behind the sealed response cache. PDOK says which municipality a
 * postcode is in, and only the collector serving it is asked. The Worker
 * provides the KV store and the HTTP client, and `defer`: how cache writes
 * run (the Worker finishes them after the answer, through `waitUntil`), and
 * `detach`: how a load that concurrent questions share runs, so it outlives
 * the request that started it (the Worker's `waitUntil` too); `coalesce`
 * switches that sharing off (`KLIKO_COALESCE_LOADS`), and `precache` reads a
 * calendar in use again after the answer (`KLIKO_PRECACHE`, see Precache.ts).
 */
import { Calendar, ResponseCache, type SealedStore } from "@kliko/core"
import { Pdok } from "@kliko/pdok"
import type * as Config from "effect/Config"
import type * as Effect from "effect/Effect"
import type * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import type { KeyValueStore } from "effect/persistence/KeyValueStore"
import type * as Redacted from "effect/Redacted"
import type { Provider } from "./Availability.ts"
import * as Collectors from "./Collectors.ts"
import * as Precache from "./Precache.ts"

/** What the Worker passes in. */
export interface Options {
  readonly disabled: ReadonlyArray<Provider>
  readonly cacheSecret: Redacted.Redacted<SealedStore.CacheSecret>
  readonly defer: (write: Effect.Effect<void>) => Effect.Effect<void>
  readonly coalesce?: boolean
  readonly precache?: boolean
  readonly detach?: (load: Effect.Effect<void>) => Effect.Effect<void>
}

/** The response cache's options: with `precache` off or absent, exactly the secret, `defer`, `coalesce` and `detach`. */
export const cacheOptions = (options: Options): Parameters<typeof ResponseCache.layer>[0] => ({
  secret: options.cacheSecret,
  defer: options.defer,
  ...Precache.cacheOptions(options.precache === true),
  ...(options.coalesce === undefined ? {} : { coalesce: options.coalesce }),
  ...(options.detach === undefined ? {} : { inFlight: { detach: options.detach } })
})

export const layer = (options: Options): Layer.Layer<Calendar.Calendar, Config.ConfigError, KeyValueStore | HttpClient.HttpClient> =>
  Calendar.layer(Collectors.enabled(options.disabled)).pipe(
    Layer.provide(Collectors.sdks),
    Layer.provide(Pdok.layer()),
    Layer.provide(ResponseCache.layer(cacheOptions(options)))
  )
