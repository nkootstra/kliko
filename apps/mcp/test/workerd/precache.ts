/**
 * The pre-cache workerd check (`bun run test:workerd`): a calendar read again after the answer, as the Worker runs
 * it. Each request goes through Alchemy's own per-event bridge (`processEvent`: the request scope, its
 * `EventLifetime`, and `WorkerExecutionContext` from workerd's ctx), and the cache's `defer` and `detach` are the
 * Worker's own (`Cloudflare.waitUntil` under the runtime context, see worker.ts). The store is a KV namespace
 * binding, whose every read and write is I/O of the event that makes it, as on Cloudflare; the window is read from
 * a slow upstream (`precacheUpstream.ts`). Freshness and the refresh age are seconds here (10 and 1), not hours.
 *
 * `GET /ask?home=&ms=&after=1&hold=&status=&gate=1` asks one home's window, the upstream holding a read `ms` long (and,
 * with `gate=1`, until `/gate?held=0`), then answering `status`; `after` makes one
 * more fetch of its own afterwards; `hold` keeps the request open that long after the window, so a client can drop it
 * while the refresh it set off is running. The answer names how the cache answered the window (`hit`, `miss`,
 * `shared`). `mode=inline` or `mode=fork` swaps `defer` and `detach` for running inline or a plain
 * fork, to show the check failing (`PC_MODE` in the runner). Answers carry counts and timings only.
 */
import type * as cf from "@cloudflare/workers-types"
import { Address, CallEvents, CollectorUnavailable, PickupType, PlainDate, ResponseCache, SealedStore, Testing } from "@kliko/core"
import type { Collector } from "@kliko/core"
import { RuntimeContext } from "alchemy/RuntimeContext"
import type { WorkerBuild } from "alchemy/Workers/Worker"
import { processEvent } from "alchemy/Workers/WorkerBridge"
import * as Context from "effect/Context"
import { Aead, Mac, SecureRandom } from "effect/crypto"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import { KeyValueStore } from "effect/persistence/KeyValueStore"
import * as Redacted from "effect/Redacted"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
// The Worker reaches these through `@alchemy.run/cloudflare`, whose index also holds deploy-time code a browser
// bundle cannot take; the module itself is the one the deployed Worker runs.
import {
  fromExecutionContext,
  waitUntil,
  WorkerExecutionContext
} from "../../../../node_modules/@alchemy.run/cloudflare/lib/Workers/WorkerRuntime.js"
import { fromKv } from "../../src/KvStore.ts"

interface Env {
  readonly CACHE: cf.KVNamespace
}

const UPSTREAM = "https://upstream.kliko.test"
const Window = Schema.Struct({ dates: Schema.Array(PlainDate.PlainDate) })

/** How long the upstream holds this request's window read, and a refresh it sets off (which runs in its context). */
const Delay = Context.Reference<number>("precache/Delay", { defaultValue: () => 0 })
/** The status the upstream answers this request's window read with, and whether the read waits at the gate. */
const Fault = Context.Reference<{ readonly status: number; readonly gate: boolean }>("precache/Fault", {
  defaultValue: () => ({ status: 200, gate: false })
})

/** A collector whose window read is one real fetch to the slow upstream. */
const collector = (id: string) =>
  Effect.map(Testing.makeFake({ id }), (fake): Collector.WasteCollector => ({
    ...fake,
    schedules: () =>
      Effect.gen(function*() {
        const client = yield* HttpClient.HttpClient
        const fault = yield* Fault
        const response = yield* client.get(`${UPSTREAM}/window?ms=${yield* Delay}&status=${fault.status}&gate=${fault.gate ? 1 : 0}`)
        if (response.status !== 200) return yield* Effect.fail("status")
        const window = yield* Schema.decodeUnknownEffect(Window)(yield* response.json)
        return [{ type: PickupType.Paper, dates: window.dates }]
      }).pipe(
        Effect.provide(FetchHttpClient.layer),
        Effect.mapError(() => new CollectorUnavailable({ collector: id, transient: true, reason: "network", detail: "upstream" }))
      )
  }))

// As worker.ts: the runtime context is filled by the first request, and work is handed to `waitUntil` under it.
const runtime = Deferred.makeUnsafe<RuntimeContext["Service"]>()
const inRuntime = <A, E>(effect: Effect.Effect<A, E, RuntimeContext>) =>
  Effect.flatMap(Deferred.await(runtime), (context) => Effect.provideService(effect, RuntimeContext, context))
const underWaitUntil = (effect: Effect.Effect<void>) =>
  inRuntime(waitUntil(effect)).pipe(Effect.catchDefect(() => Effect.andThen(Effect.logWarning("could not defer; inline"), effect)))
const fork = (effect: Effect.Effect<void>) => Effect.asVoid(Effect.forkDetach(effect))

const handOff = (mode: string) =>
  mode === "inline" ? {} : { defer: mode === "fork" ? fork : underWaitUntil, inFlight: { detach: mode === "fork" ? fork : underWaitUntil } }

/**
 * Each cache the isolate builds, by mode: `alchemy`, `inline` and `fork` as above (fresh 10 s, refreshed after 1 s);
 * `stale`, the Worker's hand-offs, fresh for 1 s and never refreshed ahead, for an outage after it.
 */
const modes: Record<string, Partial<ResponseCache.Options>> = {
  alchemy: { scheduleFresh: Duration.seconds(10), refreshAfter: Duration.seconds(1), ...handOff("alchemy") },
  inline: { scheduleFresh: Duration.seconds(10), refreshAfter: Duration.seconds(1), ...handOff("inline") },
  fork: { scheduleFresh: Duration.seconds(10), refreshAfter: Duration.seconds(1), ...handOff("fork") },
  stale: { scheduleFresh: Duration.seconds(1), defer: underWaitUntil, inFlight: { detach: underWaitUntil } }
}

let env: Env | undefined
/** KV reads answered so far (`/kvreads`): a request has read the store, and is past it, once its read counts. */
let kvReads = 0
// As the Worker's KV binding: a failed call is a typed error, which the cache counts as a miss.
const store = fromKv({
  get: (key) => Effect.tap(Effect.tryPromise(() => env!.CACHE.get(key)), () => Effect.sync(() => kvReads++)),
  put: (key, value, options) => Effect.tryPromise(() => env!.CACHE.put(key, value, options)),
  delete: (key) => Effect.tryPromise(() => env!.CACHE.delete(key))
})

/** One cached collector per mode, built once per isolate as the Worker builds its cache. */
const collectors = new Map<string, Collector.WasteCollector>()
let built: Promise<void> | undefined
const build = () =>
  built ??= Effect.runPromise(
    Effect.forEach(Object.entries(modes), ([mode, options]) =>
      Effect.gen(function*() {
        const cache = yield* ResponseCache.make({
          secret: Redacted.make(SealedStore.CacheSecret.make("a-workerd-secret-that-is-long-enough-1234")),
          ...options
        })
        collectors.set(mode, cache.wrap(yield* collector(`precache-${mode}`)))
      }), { discard: true }).pipe(
      Effect.provideService(KeyValueStore, store),
      Effect.provide(Layer.mergeAll(Mac.layerWebCrypto, Aead.layerWebCrypto).pipe(Layer.provideMerge(SecureRandom.layerWebCrypto)))
    )
  )

const ask = (url: URL) =>
  Effect.gen(function*() {
    const started = Date.now()
    const wrapped = collectors.get(url.searchParams.get("mode") ?? "alchemy")
    if (wrapped === undefined) return yield* Effect.die("unknown mode")
    const today = yield* PlainDate.today()
    const addressId = Address.Address.fields.id.make(url.searchParams.get("home") ?? "home")
    const outcome = yield* Ref.make("none")
    const schedules = yield* CallEvents.collect(
      ResponseCache.perRequest(wrapped.schedules({ addressId, from: today, to: PlainDate.addDays(today, 60) })),
      (events) => Ref.set(outcome, events.find((event) => event.kind === "schedule")?.outcome ?? "none")
    ).pipe(
      Effect.provideService(Delay, Number(url.searchParams.get("ms") ?? "0")),
      Effect.provideService(Fault, { status: Number(url.searchParams.get("status") ?? "200"), gate: url.searchParams.get("gate") === "1" })
    )
    const after = url.searchParams.get("after") === "1" ? yield* Effect.promise(() => fetch(`${UPSTREAM}/quick`).then((r) => r.text())) : ""
    const hold = url.searchParams.get("hold")
    if (hold !== null) yield* Effect.promise(() => fetch(`${UPSTREAM}/hold?ms=${hold}`).then((r) => r.text()))
    return { ok: true, schedules: schedules.length, outcome: yield* Ref.get(outcome), after, ms: Date.now() - started }
  })

/** The isolate's build, as Alchemy's bridge expects it: nothing but an empty context (no telemetry). */
const isolate = (): Promise<WorkerBuild> =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test harness: the bridge reads only these fields
  Promise.resolve({ context: Context.empty(), runtimeContext: {}, export: {}, shape: () => ({}), telemetry: () => undefined } as unknown as WorkerBuild)

export default {
  async fetch(request: Request, workerEnv: Env, ctx: cf.ExecutionContext): Promise<Response> {
    env = workerEnv
    const url = new URL(request.url)
    if (url.pathname === "/health") return new Response("ok")
    if (url.pathname === "/stats") return fetch(`${UPSTREAM}/stats`)
    if (url.pathname === "/kvctl" || url.pathname === "/gate") return fetch(`${UPSTREAM}${url.pathname}${url.search}`)
    if (url.pathname === "/kvreads") return new Response(JSON.stringify({ kvReads }))
    await build()
    return processEvent(isolate, {
      makeEffect: () => [Effect.andThen(Effect.flatMap(Effect.service(RuntimeContext), (rc) => Deferred.succeed(runtime, rc)), ask(url)), Context.empty()],
      services: () =>
        Layer.mergeAll(
          Layer.succeed(WorkerExecutionContext, fromExecutionContext(ctx, workerEnv as unknown as Record<string, unknown>)),
          Layer.succeed(RuntimeContext, RuntimeContext.of({} as RuntimeContext["Service"]))
        ),
      waitUntil: (promise) => ctx.waitUntil(promise),
      onExit: (exit) =>
        new Response(JSON.stringify(Exit.isSuccess(exit) ? exit.value : { ok: false, error: String(exit.cause).slice(0, 200) }))
    })
  }
}
