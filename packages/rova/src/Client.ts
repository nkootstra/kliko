/**
 * The `Rova` service: the API's operations, with every upstream failure
 * typed; and `collectors`, the one ROVA `WasteCollector` for `@kliko/core`'s
 * `Calendar`.
 */
import { type Address, Collector, type CollectorUnavailable, type PickupSchedule, Upstream } from "@kliko/core"
import * as Arr from "effect/Array"
import type * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import { layer as configLayer, layerConfig, type Options, RovaConfig } from "./Config.ts"
import { type UpstreamError } from "./errors.ts"
import { findAddresses, type FindAddressesError, type Found } from "./operations/findAddresses.ts"
import { makeRequester } from "./operations/request.ts"
import { schedules, type SchedulesError } from "./operations/schedules.ts"
import { Registry, registry } from "./Registry.ts"
import * as Retry from "./Retry.ts"
import { type FakeRova, fakeHttpClient } from "./Testing.ts"

export interface Interface {
  /** The address the query names, exactly as typed, if ROVA knows it, with ROVA's number for its municipality. */
  readonly findAddresses: (query: Address.AddressQuery) => Effect.Effect<Found, FindAddressesError>
  /** The address's pickups in a date range, as far as ROVA has published them. */
  readonly schedules: (query: Collector.ScheduleQuery) => Effect.Effect<ReadonlyArray<PickupSchedule>, SchedulesError>
}

export class Rova extends Context.Service<Rova, Interface>()("@kliko/rova/Rova") {
  /** Live: needs an `HttpClient`; options from `Config` (`ROVA_*`) with defaults. */
  static get layer(): Layer.Layer<Rova, Config.ConfigError, HttpClient.HttpClient> {
    return layer
  }
  /** Live with fixed options merged over the defaults. */
  static layerWith(options: Partial<Options>): Layer.Layer<Rova, never, HttpClient.HttpClient> {
    return layerWith(options)
  }
  /** The real SDK over an in-memory ROVA with these addresses (see `Testing.ts`). */
  static layerTest(rova?: FakeRova): Layer.Layer<Rova> {
    return layerTest(rova)
  }
}

export const make: Effect.Effect<Interface, never, HttpClient.HttpClient | RovaConfig> = Effect.gen(function*() {
  const request = makeRequester(yield* HttpClient.HttpClient, yield* RovaConfig, yield* Retry.Retry)
  return Rova.of({ findAddresses: findAddresses(request), schedules: schedules(request) })
})

/**
 * What a consumer of `@kliko/core` sees when ROVA fails: whether asking again
 * may help, and a reason without response content. An outage is never
 * reported as "not found" or "no pickups".
 */
export const toUnavailable = (collector: string, error: UpstreamError): CollectorUnavailable =>
  Upstream.toUnavailable(collector, error)

/**
 * The revision of this SDK's reading of the upstream: bump it when the same upstream answer would give another
 * address or schedule (a code table, a date rule, an address id format). With the registry entry it makes each
 * collector's cache version, so answers stored under the old reading are never read again.
 * `apps/mcp/test/cacheRevision.test.ts` fails until a change to this SDK's sources is recorded.
 */
export const cacheRevision = 1

/**
 * The registry as a `WasteCollector`: its id, name and coverage come from the
 * registry, and it accepts an address only if ROVA puts it in a municipality
 * the registry serves. Anything else is not this collector's address.
 */
export const toCollector = (entry: Registry, api: Interface): Collector.WasteCollector => {
  const unavailable = (e: UpstreamError) => Effect.fail(toUnavailable(entry.name, e))
  const upstream = { TransportError: unavailable, UpstreamHttpError: unavailable, UpstreamDecodeError: unavailable }
  return {
    id: entry.id,
    cacheVersion: Collector.cacheVersion(cacheRevision, Registry, entry),
    name: entry.name,
    coverage: { served: Arr.map(entry.served, (s) => s.municipality), excluded: entry.excluded, starts: entry.starts },
    findAddresses: (query) =>
      api.findAddresses(query).pipe(
        Effect.catchTags(upstream),
        Effect.flatMap((found) =>
          Arr.some(entry.served, (s) => s.rovaId === found.rovaMunicipalityId)
            ? Effect.succeed(Arr.of(found.address))
            : Effect.logDebug("rova address outside the served municipalities").pipe(
              Effect.annotateLogs({ rovaMunicipality: found.rovaMunicipalityId }),
              Effect.andThen(Effect.fail(Collector.notFoundFor(query)))
            )
        )
      ),
    schedules: (query) =>
      api.schedules(query).pipe(
        Effect.catchTags({
          ...upstream,
          // The Calendar checks the range and passes ids this collector made, so this would be a bug.
          InvalidParameters: (e) => Effect.die(e)
        })
      )
  }
}

/** ROVA as collectors for `Calendar.layer`: one, for every served municipality. */
export const collectors: Effect.Effect<Arr.NonEmptyReadonlyArray<Collector.WasteCollector>, never, Rova> = Effect.map(
  Effect.service(Rova),
  (sdk) => Arr.of(toCollector(registry, sdk))
)

export const layer: Layer.Layer<Rova, Config.ConfigError, HttpClient.HttpClient> = Layer.effect(Rova, make).pipe(
  Layer.provide(layerConfig)
)

export const layerWith = (options: Partial<Options>): Layer.Layer<Rova, never, HttpClient.HttpClient> =>
  Layer.effect(Rova, make).pipe(Layer.provide(configLayer(options)))

export const layerTest = (rova?: FakeRova): Layer.Layer<Rova> =>
  layerWith({}).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, fakeHttpClient(rova))))
