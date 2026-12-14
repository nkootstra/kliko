/**
 * The Cloudflare Worker. Construction (deploy time and cold start) binds the
 * KV cache and the guest rate limit and reads settings through `Config`,
 * which Alchemy binds as Worker secrets; `fetch` serves the app.
 */
import * as Cloudflare from "@alchemy.run/cloudflare"
import { Calendar, ResponseCache } from "@kliko/core"
import { Pdok } from "@kliko/pdok"
import { RuntimeContext } from "alchemy/RuntimeContext"
import { Stage } from "alchemy/Stage"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import { KeyValueStore } from "effect/persistence/KeyValueStore"
import * as Availability from "./Availability.ts"
import * as Collectors from "./Collectors.ts"
import { fromKv } from "./KvStore.ts"
import { GuestLimiter, makeHttpEffect } from "./Server.ts"
import * as Settings from "./Settings.ts"

/** Cached upstream answers: keys are HMACs and values are encrypted (see the SDK's SealedStore). */
export const Cache = Cloudflare.KV.Namespace("Cache")

/** Guests: 30 tool calls per minute per IP. The owner is not limited. */
const GUEST_CALLS_PER_MINUTE = 30

export default class KlikoMcp extends Cloudflare.Worker<KlikoMcp>()(
  "KlikoMcp",
  // The custom domain is a stack input (`KLIKO_DOMAIN`), attached on the prod stage only;
  // other stages (dev, PR previews) use their workers.dev URL.
  Effect.gen(function*() {
    const stage = yield* Stage
    const domain = yield* Settings.optionalString("KLIKO_DOMAIN")
    return {
      main: import.meta.url,
      compatibility: { date: "2026-11-24", flags: ["nodejs_compat"] },
      observability: { enabled: true },
      ...(stage === "prod" && Option.isSome(domain) ? { domain: domain.value } : {})
    }
  }),
  Effect.gen(function*() {
    // Binding clients need the runtime context, which exists only per request.
    // It is the same for every request to this isolate, so the first one fills it.
    const runtime = yield* Deferred.make<RuntimeContext["Service"]>()
    const kv = yield* Cloudflare.KV.ReadWriteNamespace(Cache)
    const throttle = yield* Cloudflare.RateLimit("GUEST_LIMIT", {
      namespaceId: 1101,
      simple: { limit: GUEST_CALLS_PER_MINUTE, period: 60 }
    })
    const settings = yield* Settings.config
    const disabled = yield* Availability.disabled

    const inRuntime = <A, E>(effect: Effect.Effect<A, E, RuntimeContext>) =>
      Effect.flatMap(Deferred.await(runtime), (context) => Effect.provideService(effect, RuntimeContext, context))

    const store = fromKv({
      get: (key) => inRuntime(kv.get(key)),
      put: (key, value, options) => inRuntime(kv.put(key, value, options)),
      delete: (key) => inRuntime(kv.delete(key))
    })

    const limiter = GuestLimiter.of({
      allow: (clientKey) =>
        inRuntime(throttle.limit({ key: clientKey })).pipe(
          Effect.map((outcome) => outcome.success),
          // If the limiter itself fails, let the request through rather than lock everyone out, and say so.
          Effect.tapError(() => Effect.logWarning("guest rate limiter failed; letting the call through")),
          Effect.orElseSucceed(() => true)
        )
    })

    // Cache writes finish after the answer is sent, kept alive by the event's waitUntil. Outside an
    // event (which should not happen) the write runs inline: a write is never lost to a hand-off.
    const defer = (write: Effect.Effect<void>) =>
      inRuntime(Cloudflare.waitUntil(write)).pipe(
        Effect.catchDefect(() =>
          Effect.andThen(Effect.logWarning("ResponseCache: could not defer a write; writing inline"), write))
      )

    // Every collector Kliko knows (see Collectors.ts), less any platform switched off
    // (KLIKO_DISABLED_PROVIDERS); PDOK says which municipality a postcode is in, and
    // only the collector serving it is asked.
    const Answers = Calendar.layer(Collectors.enabled(disabled)).pipe(
      Layer.provide(Collectors.sdks),
      Layer.provide(Pdok.layer()),
      Layer.provide(ResponseCache.layer({ secret: settings.cacheSecret, defer })),
      Layer.provide(Layer.succeed(KeyValueStore, store)),
      Layer.provide(FetchHttpClient.layer)
    )

    const app = yield* makeHttpEffect.pipe(
      Effect.provide(Layer.mergeAll(Answers, Settings.layerWith(settings), Layer.succeed(GuestLimiter, limiter))),
      Effect.orDie
    )

    return {
      fetch: Effect.gen(function*() {
        yield* Deferred.succeed(runtime, yield* RuntimeContext)
        return yield* app
      })
    }
  }).pipe(
    Effect.provide(Layer.mergeAll(Cloudflare.KV.ReadWriteNamespaceBinding, Cloudflare.Workers.RateLimitBinding))
  )
) {}
