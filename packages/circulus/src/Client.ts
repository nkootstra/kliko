/**
 * The `Circulus` service: the calendar site's operations, with every upstream failure
 * typed; and `collectors`, the one Circulus `WasteCollector` for `@kliko/core`'s
 * `Calendar`.
 */
import { type Address, Collector, type CollectorUnavailable, type PickupSchedule, Upstream } from "@kliko/core"
import * as Arr from "effect/Array"
import type * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import { layer as configLayer, layerConfig, type Options, CirculusConfig } from "./Config.ts"
import { type UpstreamError } from "./errors.ts"
import { findAddresses, type FindAddressesError, type Found } from "./operations/findAddresses.ts"
import { makeSessions } from "./operations/session.ts"
import { schedules, type SchedulesError } from "./operations/schedules.ts"
import { Registry, registry } from "./Registry.ts"
import * as Retry from "./Retry.ts"
import { type FakeCirculus, fakeHttpClient } from "./Testing.ts"

export interface Interface {
  /** The address the query names, exactly as typed, if Circulus knows it, with Circulus's number for its municipality. */
  readonly findAddresses: (query: Address.AddressQuery) => Effect.Effect<Found, FindAddressesError>
  /** The address's pickups in a date range, as far as Circulus has published them. */
  readonly schedules: (query: Collector.ScheduleQuery) => Effect.Effect<ReadonlyArray<PickupSchedule>, SchedulesError>
}

export class Circulus extends Context.Service<Circulus, Interface>()("@kliko/circulus/Circulus") {
  /** Live: needs an `HttpClient`; options from `Config` (`Circulus_*`) with defaults. */
  static get layer(): Layer.Layer<Circulus, Config.ConfigError, HttpClient.HttpClient> {
    return layer
  }
  /** Live with fixed options merged over the defaults. */
  static layerWith(options: Partial<Options>): Layer.Layer<Circulus, never, HttpClient.HttpClient> {
    return layerWith(options)
  }
  /** The real SDK over an in-memory Circulus with these addresses (see `Testing.ts`). */
  static layerTest(circulus?: FakeCirculus): Layer.Layer<Circulus> {
    return layerTest(circulus)
  }
}

export const make: Effect.Effect<Interface, never, HttpClient.HttpClient | CirculusConfig> = Effect.gen(function*() {
  const sessions = makeSessions(yield* HttpClient.HttpClient, yield* CirculusConfig, yield* Retry.Retry)
  return Circulus.of({ findAddresses: findAddresses(sessions), schedules: schedules(sessions) })
})

/**
 * What a consumer of `@kliko/core` sees when Circulus fails: whether asking again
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
 * registry, and it accepts an address only if Circulus puts it in a municipality
 * the registry serves. Anything else is not this collector's address.
 */
export const toCollector = (entry: Registry, api: Interface): Collector.WasteCollector => {
  const unavailable = (e: UpstreamError) => Effect.fail(toUnavailable(entry.name, e))
  const upstream = { TransportError: unavailable, UpstreamHttpError: unavailable, UpstreamDecodeError: unavailable }
  return {
    id: entry.id,
    cacheVersion: Collector.cacheVersion(cacheRevision, Registry, entry),
    name: entry.name,
    coverage: { served: Arr.map(entry.served, (s) => s.municipality), excluded: entry.excluded },
    findAddresses: (query) =>
      api.findAddresses(query).pipe(
        Effect.catchTags(upstream),
        Effect.flatMap((found) =>
          Arr.some(entry.served, (s) => s.circulusId === found.circulusMunicipalityId)
            ? Effect.succeed(Arr.of(found.address))
            : Effect.logDebug("circulus address outside the served municipalities").pipe(
              Effect.annotateLogs({ circulusMunicipality: found.circulusMunicipalityId }),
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

/** Circulus as collectors for `Calendar.layer`: one, for every served municipality. */
export const collectors: Effect.Effect<Arr.NonEmptyReadonlyArray<Collector.WasteCollector>, never, Circulus> = Effect.map(
  Effect.service(Circulus),
  (sdk) => Arr.of(toCollector(registry, sdk))
)

export const layer: Layer.Layer<Circulus, Config.ConfigError, HttpClient.HttpClient> = Layer.effect(Circulus, make).pipe(
  Layer.provide(layerConfig)
)

export const layerWith = (options: Partial<Options>): Layer.Layer<Circulus, never, HttpClient.HttpClient> =>
  Layer.effect(Circulus, make).pipe(Layer.provide(configLayer(options)))

export const layerTest = (circulus?: FakeCirculus): Layer.Layer<Circulus> =>
  layerWith({}).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, fakeHttpClient(circulus))))
