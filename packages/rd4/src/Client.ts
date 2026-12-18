/**
 * The `Rd4` service: the API's operations, with every upstream failure typed;
 * and `collectors`, one `WasteCollector` per registry entry (Rd4, Gemeente
 * Maastricht, Geul en Maas) for `@kliko/core`'s `Calendar`.
 */
import { type Address, Collector, type CollectorUnavailable, PickupSchedule, PickupType, PlainDate, Upstream } from "@kliko/core"
import * as Arr from "effect/Array"
import type * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import { layer as configLayer, layerConfig, type Options, Rd4Config } from "./Config.ts"
import { type UpstreamError } from "./errors.ts"
import { calendar, type CalendarError } from "./operations/calendar.ts"
import { findAddresses, type FindAddressesError } from "./operations/findAddresses.ts"
import { makeRequester } from "./operations/request.ts"
import { makeYears } from "./operations/years.ts"
import { entries, Entry as RegistryEntry } from "./Registry.ts"
import * as Retry from "./Retry.ts"
import * as Rd4PickupType from "./schemas/PickupType.ts"
import { type FakeRd4, fakeHttpClient } from "./Testing.ts"
import type { Entry } from "./schemas/Wire.ts"

export interface Interface {
  /** The address the query names, exactly as typed, if Rd4 knows it. */
  readonly findAddresses: (query: Address.AddressQuery) => Effect.Effect<Address.Address, FindAddressesError>
  /** Rd4's entries (a day and a code) for the address in a date range, as far as Rd4 has published them. */
  readonly calendar: (query: Collector.ScheduleQuery) => Effect.Effect<ReadonlyArray<Entry>, CalendarError>
}

export class Rd4 extends Context.Service<Rd4, Interface>()("@kliko/rd4/Rd4") {
  /** Live: needs an `HttpClient`; options from `Config` (`RD4_*`) with defaults. */
  static get layer(): Layer.Layer<Rd4, Config.ConfigError, HttpClient.HttpClient> {
    return layer
  }
  /** Live with fixed options merged over the defaults. */
  static layerWith(options: Partial<Options>): Layer.Layer<Rd4, never, HttpClient.HttpClient> {
    return layerWith(options)
  }
  /** The real SDK over an in-memory Rd4 with these addresses (see `Testing.ts`). */
  static layerTest(rd4?: FakeRd4): Layer.Layer<Rd4> {
    return layerTest(rd4)
  }
}

export const make: Effect.Effect<Interface, never, HttpClient.HttpClient | Rd4Config> = Effect.gen(function*() {
  const request = makeRequester(yield* HttpClient.HttpClient, yield* Rd4Config, yield* Retry.Retry)
  const years = yield* makeYears(request)
  return Rd4.of({ findAddresses: findAddresses(request, years), calendar: calendar(years) })
})

/**
 * Rd4's entries as a collector's schedules: each code mapped to its type
 * (`SKIP` codes dropped), grouped by type with every day once in date order,
 * the collector's put-out rule attached where it has one. Pure, so the rules
 * are tested without HTTP.
 */
export const toSchedules = (entry: RegistryEntry, list: ReadonlyArray<Entry>): ReadonlyArray<PickupSchedule> => {
  const typed = Arr.getSomes(Arr.map(list, (e) => Option.map(Rd4PickupType.fromCode(e.type), (type) => ({ type, code: e.type, date: e.date }))))
  const byType = Arr.groupBy(typed, (pickup) => PickupType.key(pickup.type))
  return Arr.sort(
    Arr.map(Record.values(byType), (group): PickupSchedule => {
      const first = Arr.headNonEmpty(group)
      const dates = Arr.dedupe(Arr.sort(Arr.map(group, (pickup) => pickup.date), PlainDate.Order))
      return Option.match(Record.get(entry.putOut, first.code), {
        onNone: () => ({ type: first.type, dates }),
        onSome: (putOut) => ({ type: first.type, dates, putOut })
      })
    }),
    Rd4PickupType.ScheduleOrder
  )
}

/**
 * What a consumer of `@kliko/core` sees when Rd4 fails: whether asking again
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
 * A registry entry as a `WasteCollector`. Rd4's answer names no
 * municipality: the `Calendar` routes an address here only when PDOK puts it
 * in a municipality this entry serves, and Rd4 then confirms the exact
 * address (letter and addition included) exists.
 */
export const toCollector = (entry: RegistryEntry, api: Interface): Collector.WasteCollector => {
  const unavailable = (e: UpstreamError) => Effect.fail(toUnavailable(entry.name, e))
  const upstream = { TransportError: unavailable, UpstreamHttpError: unavailable, UpstreamDecodeError: unavailable }
  return {
    id: entry.id,
    cacheVersion: Collector.cacheVersion(cacheRevision, RegistryEntry, entry),
    name: entry.name,
    coverage: { served: entry.served, excluded: entry.excluded },
    attribution: entry.attribution,
    findAddresses: (query) => api.findAddresses(query).pipe(Effect.map(Arr.of), Effect.catchTags(upstream)),
    schedules: (query) =>
      api.calendar(query).pipe(
        Effect.map((list) => toSchedules(entry, list)),
        Effect.tap((schedules) => {
          const unknown = Arr.filter(schedules, (s) => PickupType.PickupType.guards.Unknown(s.type))
          return Arr.isReadonlyArrayNonEmpty(unknown)
            ? Effect.logDebug("rd4 entries with an unmapped code").pipe(
              Effect.annotateLogs({ collector: entry.id, codes: Arr.map(unknown, (s) => PickupType.key(s.type)).join(", ") })
            )
            : Effect.void
        }),
        Effect.catchTags({
          ...upstream,
          // The Calendar checks the range and passes ids this collector made, so this would be a bug.
          InvalidParameters: (e) => Effect.die(e)
        })
      )
  }
}

/** Rd4's platform as collectors for `Calendar.layer`: one per registry entry. */
export const collectors: Effect.Effect<Arr.NonEmptyReadonlyArray<Collector.WasteCollector>, never, Rd4> = Effect.map(
  Effect.service(Rd4),
  (sdk) => Arr.map(entries, (entry) => toCollector(entry, sdk))
)

export const layer: Layer.Layer<Rd4, Config.ConfigError, HttpClient.HttpClient> = Layer.effect(Rd4, make).pipe(
  Layer.provide(layerConfig)
)

export const layerWith = (options: Partial<Options>): Layer.Layer<Rd4, never, HttpClient.HttpClient> =>
  Layer.effect(Rd4, make).pipe(Layer.provide(configLayer(options)))

export const layerTest = (rd4?: FakeRd4): Layer.Layer<Rd4> =>
  layerWith({}).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, fakeHttpClient(rd4))))
