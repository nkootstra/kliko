/**
 * The `Opzet` service: Opzet's operations for any deployment in the registry,
 * with every upstream failure typed; and `collectors`, one `WasteCollector`
 * per deployment, for `@kliko/core`'s `Calendar`.
 */
import { type Address, Collector, type CollectorUnavailable, type PickupSchedule, PickupType, Upstream } from "@kliko/core"
import * as Arr from "effect/Array"
import type * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import { layer as configLayer, layerConfig, OpzetConfig, type Options } from "./Config.ts"
import { Deployment, deployments } from "./Deployment.ts"
import { type UpstreamError } from "./errors.ts"
import { findAddresses, type FindAddressesError } from "./operations/findAddresses.ts"
import { makeCaller } from "./operations/request.ts"
import { schedules, type SchedulesError } from "./operations/schedules.ts"
import * as Retry from "./Retry.ts"
import { type FakeDeployment, fakeHttpClient } from "./Testing.ts"

/** Opzet's operations for one deployment. */
export interface DeploymentApi {
  /** The addresses at the queried number that match the query and lie in a served municipality. */
  readonly findAddresses: (
    query: Address.AddressQuery
  ) => Effect.Effect<Arr.NonEmptyReadonlyArray<Address.Address>, FindAddressesError>
  /** The address's pickups in a date range, from every calendar year it touches. */
  readonly schedules: (query: Collector.ScheduleQuery) => Effect.Effect<ReadonlyArray<PickupSchedule>, SchedulesError>
}

export interface Interface {
  /** The API of a registry deployment. Hosts come only from the registry, never from callers. */
  readonly forDeployment: (deployment: Deployment) => DeploymentApi
}

export class Opzet extends Context.Service<Opzet, Interface>()("@kliko/opzet/Opzet") {
  /** Live: needs an `HttpClient`; options from `Config` (`OPZET_*`) with defaults. */
  static get layer(): Layer.Layer<Opzet, Config.ConfigError, HttpClient.HttpClient> {
    return layer
  }
  /** Live with fixed options merged over the defaults. */
  static layerWith(options: Partial<Options>): Layer.Layer<Opzet, never, HttpClient.HttpClient> {
    return layerWith(options)
  }
  /** The real SDK over an in-memory Opzet with these deployments' data (see `Testing.ts`). */
  static layerTest(...data: ReadonlyArray<FakeDeployment>): Layer.Layer<Opzet> {
    return layerTest(...data)
  }
}

export const make: Effect.Effect<Interface, never, HttpClient.HttpClient | OpzetConfig> = Effect.gen(function*() {
  const client = yield* HttpClient.HttpClient
  const options = yield* OpzetConfig
  const caller = makeCaller(client, options, yield* Retry.Retry)
  return Opzet.of({
    forDeployment: (deployment) => ({
      findAddresses: findAddresses(caller, deployment),
      schedules: schedules(caller, deployment)
    })
  })
})

/**
 * What a consumer of `@kliko/core` sees when a deployment fails: whether
 * asking again may help, and a reason without the payload (which can echo an
 * address). An outage is never reported as "not found" or "no pickups".
 */
export const toUnavailable = (collector: string, error: UpstreamError): CollectorUnavailable =>
  Upstream.toUnavailable(collector, error)

/**
 * The revision of this SDK's reading of the upstream: bump it when the same upstream answer would give another
 * address or schedule (a code table, a date rule, an address id format). With the registry entry it makes each
 * collector's cache version, so answers stored under the old reading are never read again.
 * `apps/mcp/test/cacheRevision.test.ts` fails until a change to this SDK's sources is recorded.
 */
export const cacheRevision = 7

/** One deployment as a `WasteCollector`: its id, name and coverage come from the registry. */
export const toCollector = (deployment: Deployment, api: DeploymentApi): Collector.WasteCollector => {
  const unavailable = (e: UpstreamError) => Effect.fail(toUnavailable(deployment.name, e))
  const upstream = { TransportError: unavailable, UpstreamHttpError: unavailable, UpstreamDecodeError: unavailable }
  return {
    id: deployment.id,
    cacheVersion: Collector.cacheVersion(cacheRevision, Deployment, deployment),
    name: deployment.name,
    coverage: {
      served: deployment.served,
      excluded: deployment.excluded,
      handovers: deployment.handovers,
      starts: deployment.starts
    },
    findAddresses: (query) => api.findAddresses(query).pipe(Effect.catchTags(upstream)),
    schedules: (query) =>
      api.schedules(query).pipe(
        // Listed so they can be mapped: each key is a stream's title (or "stream N"), never an address.
        Effect.tap((schedules) => {
          const unknown = Arr.filter(schedules, (s) => PickupType.PickupType.guards.Unknown(s.type))
          return Arr.isReadonlyArrayNonEmpty(unknown)
            ? Effect.logDebug("opzet streams with an unmapped icon").pipe(
              Effect.annotateLogs({ collector: deployment.id, streams: Arr.map(unknown, (s) => PickupType.key(s.type)).join(", ") })
            )
            : Effect.void
        }),
        Effect.catchTags({
          ...upstream,
          // The Calendar checks the range before asking, so this would be a bug.
          InvalidParameters: (e) => Effect.die(e)
        })
      )
  }
}

/** The given deployments as collectors. */
export const collectorsFor = (
  list: Arr.NonEmptyReadonlyArray<Deployment>
): Effect.Effect<Arr.NonEmptyReadonlyArray<Collector.WasteCollector>, never, Opzet> =>
  Effect.map(Effect.service(Opzet), (sdk) => Arr.map(list, (d) => toCollector(d, sdk.forDeployment(d))))

/** Every deployment in the registry, as collectors for `Calendar.layer`. */
export const collectors: Effect.Effect<Arr.NonEmptyReadonlyArray<Collector.WasteCollector>, never, Opzet> =
  collectorsFor(deployments)

export const layer: Layer.Layer<Opzet, Config.ConfigError, HttpClient.HttpClient> = Layer.effect(Opzet, make).pipe(
  Layer.provide(layerConfig)
)

export const layerWith = (options: Partial<Options>): Layer.Layer<Opzet, never, HttpClient.HttpClient> =>
  Layer.effect(Opzet, make).pipe(Layer.provide(configLayer(options)))

export const layerTest = (...data: ReadonlyArray<FakeDeployment>): Layer.Layer<Opzet> =>
  layerWith({}).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, fakeHttpClient(...data))))
