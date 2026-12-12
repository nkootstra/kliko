/**
 * The `MijnAfvalwijzer` service: the site's operations, with every upstream
 * failure typed; and `collectors`, one `WasteCollector` per registry entry,
 * for `@kliko/core`'s `Calendar`.
 */
import { type Address, type Collector, CollectorUnavailable, type PickupSchedule } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Cache from "effect/Cache"
import type * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import * as Match from "effect/Match"
import { layer as configLayer, layerConfig, MijnAfvalwijzerConfig, type Options } from "./Config.ts"
import { isTransient, type UpstreamError } from "./errors.ts"
import { findAddresses, type FindAddressesError } from "./operations/findAddresses.ts"
import { makeReader, type Reader } from "./operations/request.ts"
import { schedules, type SchedulesError } from "./operations/schedules.ts"
import { type Entry, entries } from "./Registry.ts"
import * as Retry from "./Retry.ts"
import { type FakeSite, fakeHttpClient } from "./Testing.ts"

/** The site's operations, with one registry entry's waste-type rules. */
export interface EntryApi {
  /** The address the query names, exactly as typed, if the site knows it. */
  readonly findAddresses: (
    query: Address.AddressQuery
  ) => Effect.Effect<Arr.NonEmptyReadonlyArray<Address.Address>, FindAddressesError>
  /** The address's pickups in a date range, as far as the page publishes them. */
  readonly schedules: (query: Collector.ScheduleQuery) => Effect.Effect<ReadonlyArray<PickupSchedule>, SchedulesError>
}

export interface Interface {
  /** The API for a registry entry. The host is fixed; entries add only their own type rules. */
  readonly forEntry: (entry: Entry) => EntryApi
}

export class MijnAfvalwijzer
  extends Context.Service<MijnAfvalwijzer, Interface>()("@kliko/mijnafvalwijzer/MijnAfvalwijzer")
{
  /** Live: needs an `HttpClient`; options from `Config` (`MIJNAFVALWIJZER_*`) with defaults. */
  static get layer(): Layer.Layer<MijnAfvalwijzer, Config.ConfigError, HttpClient.HttpClient> {
    return layer
  }
  /** Live with fixed options merged over the defaults. */
  static layerWith(options: Partial<Options>): Layer.Layer<MijnAfvalwijzer, never, HttpClient.HttpClient> {
    return layerWith(options)
  }
  /** The real SDK over an in-memory site with these pages (see `Testing.ts`). */
  static layerTest(site?: FakeSite): Layer.Layer<MijnAfvalwijzer> {
    return layerTest(site)
  }
}

/**
 * How long a decoded page is reused. A lookup and the calendar that follows
 * it read the same page; within this window they share one request, and
 * concurrent reads of one page share one request too. Failures are never
 * reused. Only the decoded heading and dates are kept, in this Worker's
 * memory, never in a store.
 */
export const PAGE_TTL: Duration.Duration = Duration.seconds(30)

export const make: Effect.Effect<Interface, never, HttpClient.HttpClient | MijnAfvalwijzerConfig> = Effect.gen(
  function*() {
    const client = yield* HttpClient.HttpClient
    const options = yield* MijnAfvalwijzerConfig
    const read = makeReader(client, options, yield* Retry.Retry)
    const pages = yield* Cache.makeWith(read, {
      capacity: 32,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? PAGE_TTL : Duration.zero)
    })
    const cached: Reader = (path) => Cache.get(pages, path)
    return MijnAfvalwijzer.of({
      forEntry: (entry) => ({
        findAddresses: findAddresses(cached),
        schedules: schedules(cached, entry.types)
      })
    })
  }
)

/**
 * What a consumer of `@kliko/core` sees when the site fails: whether asking
 * again may help, and a reason without page content. An outage is never
 * reported as "not found" or "no pickups".
 */
export const toUnavailable = (collector: string, error: UpstreamError): CollectorUnavailable =>
  new CollectorUnavailable({
    collector,
    transient: isTransient(error),
    detail: Match.valueTags(error, {
      TransportError: (e) => `${e.operation}: ${e.reason}`,
      UpstreamHttpError: (e) => `${e.operation}: HTTP ${e.status}`,
      UpstreamDecodeError: (e) => `${e.operation}: unreadable page`
    })
  })

/** One registry entry as a `WasteCollector`: its id, name and coverage come from the registry. */
export const toCollector = (entry: Entry, api: EntryApi): Collector.WasteCollector => {
  const unavailable = (e: UpstreamError) => Effect.fail(toUnavailable(entry.name, e))
  const upstream = { TransportError: unavailable, UpstreamHttpError: unavailable, UpstreamDecodeError: unavailable }
  return {
    id: entry.id,
    name: entry.name,
    coverage: { served: entry.served, excluded: entry.excluded },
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

/** The given entries as collectors. */
export const collectorsFor = (
  list: Arr.NonEmptyReadonlyArray<Entry>
): Effect.Effect<Arr.NonEmptyReadonlyArray<Collector.WasteCollector>, never, MijnAfvalwijzer> =>
  Effect.map(Effect.service(MijnAfvalwijzer), (sdk) => Arr.map(list, (e) => toCollector(e, sdk.forEntry(e))))

/** Every entry in the registry, as collectors for `Calendar.layer`. */
export const collectors: Effect.Effect<Arr.NonEmptyReadonlyArray<Collector.WasteCollector>, never, MijnAfvalwijzer> =
  collectorsFor(entries)

export const layer: Layer.Layer<MijnAfvalwijzer, Config.ConfigError, HttpClient.HttpClient> = Layer.effect(
  MijnAfvalwijzer,
  make
).pipe(Layer.provide(layerConfig))

export const layerWith = (options: Partial<Options>): Layer.Layer<MijnAfvalwijzer, never, HttpClient.HttpClient> =>
  Layer.effect(MijnAfvalwijzer, make).pipe(Layer.provide(configLayer(options)))

export const layerTest = (site?: FakeSite): Layer.Layer<MijnAfvalwijzer> =>
  layerWith({}).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, fakeHttpClient(site))))
