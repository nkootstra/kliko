/**
 * The `Amsterdam` service: the Afvalwijzer table's operations, with every
 * upstream failure typed; and `collectors`, the one Amsterdam
 * `WasteCollector` for `@kliko/core`'s `Calendar`.
 */
import { type Address, Collector, CollectorUnavailable, type InvalidParameters, type PickupSchedule, Upstream } from "@kliko/core"
import * as Arr from "effect/Array"
import type * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import * as Match from "effect/Match"
import { AmsterdamConfig, layer as configLayer, layerConfig, type Options } from "./Config.ts"
import { isTransient, type UpstreamError } from "./errors.ts"
import { findAddresses, type FindAddressesError } from "./operations/findAddresses.ts"
import { makeRows } from "./operations/request.ts"
import { readings, schedules, type SchedulesError } from "./operations/schedules.ts"
import { Registry, registry } from "./Registry.ts"
import * as Retry from "./Retry.ts"
import type { Reading } from "./schemas/Rule.ts"
import { type FakeAmsterdam, fakeHttpClient } from "./Testing.ts"

export interface Interface {
  /** Every home the query can mean, as Amsterdam lists it (see `findAddresses.ts`). */
  readonly findAddresses: (query: Address.AddressQuery) => Effect.Effect<Arr.NonEmptyReadonlyArray<Address.Address>, FindAddressesError>
  /** The address's pickups in a date range, as far as its rules are known. */
  readonly schedules: (query: Collector.ScheduleQuery) => Effect.Effect<ReadonlyArray<PickupSchedule>, SchedulesError>
  /** How each of the address's collections reads (for the live check's counts). */
  readonly readings: (addressId: string) => Effect.Effect<ReadonlyArray<Reading>, InvalidParameters | UpstreamError>
}

export class Amsterdam extends Context.Service<Amsterdam, Interface>()("@kliko/amsterdam/Amsterdam") {
  /** Live: needs an `HttpClient`; options from `Config` (`AMSTERDAM_*`) with defaults. */
  static get layer(): Layer.Layer<Amsterdam, Config.ConfigError, HttpClient.HttpClient> {
    return layer
  }
  /** Live with fixed options merged over the defaults. */
  static layerWith(options: Partial<Options>): Layer.Layer<Amsterdam, never, HttpClient.HttpClient> {
    return layerWith(options)
  }
  /** The real SDK over an in-memory Afvalwijzer table with these homes (see `Testing.ts`). */
  static layerTest(table?: FakeAmsterdam): Layer.Layer<Amsterdam> {
    return layerTest(table)
  }
}

export const make: Effect.Effect<Interface, never, HttpClient.HttpClient | AmsterdamConfig> = Effect.gen(function*() {
  const rows = makeRows(yield* HttpClient.HttpClient, yield* AmsterdamConfig, yield* Retry.Retry)
  return Amsterdam.of({
    findAddresses: findAddresses(rows),
    schedules: schedules(rows, registry.parity),
    readings: readings(rows)
  })
})

/**
 * What a consumer of `@kliko/core` sees when Amsterdam's API fails: whether
 * asking again may help, and a reason without response content. An outage is
 * never reported as "not found" or "no pickups".
 */
export const toUnavailable = (collector: string, error: UpstreamError): CollectorUnavailable =>
  Match.valueTags(error, {
    TransportError: (e) => Upstream.toUnavailable(collector, e),
    UpstreamHttpError: (e) => Upstream.toUnavailable(collector, e),
    UpstreamDecodeError: (e) => Upstream.toUnavailable(collector, e),
    ApiKeyRefused: (e) =>
      new CollectorUnavailable({
        collector,
        transient: isTransient(e),
        reason: "refused",
        detail: `${e.operation}: ${e.keyConfigured ? "API key refused" : "API key required"}`
      })
  })

/**
 * The revision of this SDK's reading of the upstream: bump it when the same upstream answer would give another
 * address or schedule (a code table, a date rule, an address id format). With the registry entry it makes each
 * collector's cache version, so answers stored under the old reading are never read again.
 * `apps/mcp/test/cacheRevision.test.ts` fails until a change to this SDK's sources is recorded.
 */
export const cacheRevision = 2

/** The registry as a `WasteCollector`. Amsterdam's table holds only Amsterdam, so a home found there is served. */
export const toCollector = (entry: Registry, api: Interface): Collector.WasteCollector => {
  const unavailable = (e: UpstreamError) => Effect.fail(toUnavailable(entry.name, e))
  const upstream = {
    TransportError: unavailable,
    UpstreamHttpError: unavailable,
    ApiKeyRefused: unavailable,
    UpstreamDecodeError: unavailable
  }
  return {
    id: entry.id,
    cacheVersion: Collector.cacheVersion(cacheRevision, Registry, entry),
    name: entry.name,
    coverage: { served: entry.served, excluded: entry.excluded },
    attribution: entry.attribution.text,
    findAddresses: (query) => api.findAddresses(query).pipe(Effect.catchTags(upstream)),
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

/** Amsterdam as collectors for `Calendar.layer`: one. */
export const collectors: Effect.Effect<Arr.NonEmptyReadonlyArray<Collector.WasteCollector>, never, Amsterdam> = Effect.map(
  Effect.service(Amsterdam),
  (sdk) => Arr.of(toCollector(registry, sdk))
)

export const layer: Layer.Layer<Amsterdam, Config.ConfigError, HttpClient.HttpClient> = Layer.effect(Amsterdam, make).pipe(
  Layer.provide(layerConfig)
)

export const layerWith = (options: Partial<Options>): Layer.Layer<Amsterdam, never, HttpClient.HttpClient> =>
  Layer.effect(Amsterdam, make).pipe(Layer.provide(configLayer(options)))

export const layerTest = (table?: FakeAmsterdam): Layer.Layer<Amsterdam> =>
  layerWith({}).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, fakeHttpClient(table))))
