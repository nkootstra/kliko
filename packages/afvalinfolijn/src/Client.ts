/**
 * The `Afvalinfolijn` service: the API's operations, with every upstream
 * failure typed; and `collectors`, one `WasteCollector` per registry entry
 * (Bergen (L), Oosterhout) for `@kliko/core`'s `Calendar`.
 */
import { type Address, Collector, CollectorUnavailable, InvalidParameters, PickupSchedule, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import type * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import { AfvalinfolijnConfig, layer as configLayer, layerConfig, type Options } from "./Config.ts"
import { isTransient, type UpstreamError, UpstreamDecodeError } from "./errors.ts"
import { calendar, type CalendarError } from "./operations/calendar.ts"
import { findAddresses, type FindAddressesError, type Found, keyFromId } from "./operations/findAddresses.ts"
import { makeRequester } from "./operations/request.ts"
import { entries, type Entry as RegistryEntry } from "./Registry.ts"
import * as Retry from "./Retry.ts"
import * as AfvalinfolijnPickupType from "./schemas/PickupType.ts"
import { type FakeAfvalinfolijn, fakeHttpClient } from "./Testing.ts"
import type { Entry } from "./schemas/Wire.ts"

export interface Interface {
  /** The address the query names, exactly as typed (letter and addition included), if Afvalinfolijn knows it, with GSD's municipality. */
  readonly findAddresses: (query: Address.AddressQuery) => Effect.Effect<Found, FindAddressesError>
  /** The address's days (a day and a stream name) in a date range, through the last year listed to its end. */
  readonly calendar: (query: Collector.ScheduleQuery) => Effect.Effect<ReadonlyArray<Entry>, CalendarError>
}

export class Afvalinfolijn extends Context.Service<Afvalinfolijn, Interface>()("@kliko/afvalinfolijn/Afvalinfolijn") {
  /** Live: needs an `HttpClient`; options from `Config` (`AFVALINFOLIJN_*`) with defaults. */
  static get layer(): Layer.Layer<Afvalinfolijn, Config.ConfigError, HttpClient.HttpClient> {
    return layer
  }
  /** Live with fixed options merged over the defaults. */
  static layerWith(options: Partial<Options>): Layer.Layer<Afvalinfolijn, never, HttpClient.HttpClient> {
    return layerWith(options)
  }
  /** The real SDK over an in-memory Afvalinfolijn with these municipalities (see `Testing.ts`). */
  static layerTest(fake?: FakeAfvalinfolijn): Layer.Layer<Afvalinfolijn> {
    return layerTest(fake)
  }
}

export const make: Effect.Effect<Interface, never, HttpClient.HttpClient | AfvalinfolijnConfig> = Effect.gen(function*() {
  const request = makeRequester(yield* HttpClient.HttpClient, yield* AfvalinfolijnConfig, yield* Retry.Retry)
  return Afvalinfolijn.of({ findAddresses: findAddresses(request), calendar: calendar(request) })
})

/**
 * The days as a collector's schedules: each stream name mapped to its type
 * under the entry's own table (`SKIP` streams dropped, unlisted names
 * `Unknown`), grouped by type with every day once in date order, the
 * municipality's put-out rule attached where it has one. Pure, so the rules
 * are tested without HTTP.
 */
export const toSchedules = (entry: RegistryEntry, list: ReadonlyArray<Entry>): ReadonlyArray<PickupSchedule> => {
  const typed = Arr.getSomes(
    Arr.map(list, (e) => Option.map(AfvalinfolijnPickupType.fromName(entry.streams, e.stream), (type) => ({ type, code: e.stream, date: e.date })))
  )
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
    AfvalinfolijnPickupType.ScheduleOrder
  )
}

/**
 * What a consumer of `@kliko/core` sees when Afvalinfolijn fails: whether asking again
 * may help, and a reason without response content. An outage is never
 * reported as "not found" or "no pickups".
 */
export const toUnavailable = (collector: string, error: UpstreamError): CollectorUnavailable =>
  new CollectorUnavailable({
    collector,
    transient: isTransient(error),
    detail: Match.valueTags(error, {
      TransportError: (e) => `${e.operation}: ${e.reason}`,
      UpstreamHttpError: (e) => `${e.operation}: HTTP ${e.status}`,
      UpstreamDecodeError: (e) => `${e.operation}: unreadable response`
    })
  })

/**
 * A found address in this entry's municipality on GSD's platform; one the API
 * places in another municipality is an answer the collector cannot use (PDOK
 * and GSD disagree), never another municipality's calendar.
 */
const inMunicipality = (entry: RegistryEntry) => (found: Found): Effect.Effect<Address.Address, UpstreamDecodeError> =>
  found.municipalityId === entry.municipalityId
    ? Effect.succeed(found.address)
    : Effect.fail(new UpstreamDecodeError({ operation: "address", issue: "the address is in another municipality on the platform" }))

/**
 * A registry entry as a `WasteCollector`. The `Calendar` routes an address
 * here only when PDOK puts it in the municipality this entry serves;
 * Afvalinfolijn then confirms the exact address (letter and addition
 * included) and its municipality on GSD's platform.
 */
export const toCollector = (entry: RegistryEntry, api: Interface): Collector.WasteCollector => {
  const unavailable = (e: UpstreamError) => Effect.fail(toUnavailable(entry.name, e))
  const upstream = { TransportError: unavailable, UpstreamHttpError: unavailable, UpstreamDecodeError: unavailable }
  return {
    id: entry.id,
    name: entry.name,
    coverage: { served: entry.served, excluded: entry.excluded },
    attribution: entry.attribution,
    findAddresses: (query) =>
      api.findAddresses(query).pipe(Effect.flatMap(inMunicipality(entry)), Effect.map(Arr.of), Effect.catchTags(upstream)),
    schedules: (query) =>
      keyFromId(query.addressId).pipe(
        Effect.flatMap((key) =>
          key.municipalityId === entry.municipalityId
            ? api.calendar(query)
            : Effect.fail(new InvalidParameters({ message: "an address id of another municipality" }))
        ),
        Effect.map((list) => toSchedules(entry, list)),
        Effect.tap((schedules) => {
          const unknown = Arr.filter(schedules, (s) => PickupType.PickupType.guards.Unknown(s.type))
          return Arr.isReadonlyArrayNonEmpty(unknown)
            ? Effect.logDebug("afvalinfolijn streams with an unmapped name").pipe(
              Effect.annotateLogs({ collector: entry.id, streams: Arr.map(unknown, (s) => PickupType.key(s.type)).join(", ") })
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

/** Afvalinfolijn's platform as collectors for `Calendar.layer`: one per registry entry. */
export const collectors: Effect.Effect<Arr.NonEmptyReadonlyArray<Collector.WasteCollector>, never, Afvalinfolijn> = Effect.map(
  Effect.service(Afvalinfolijn),
  (sdk) => Arr.map(entries, (entry) => toCollector(entry, sdk))
)

export const layer: Layer.Layer<Afvalinfolijn, Config.ConfigError, HttpClient.HttpClient> = Layer.effect(Afvalinfolijn, make).pipe(
  Layer.provide(layerConfig)
)

export const layerWith = (options: Partial<Options>): Layer.Layer<Afvalinfolijn, never, HttpClient.HttpClient> =>
  Layer.effect(Afvalinfolijn, make).pipe(Layer.provide(configLayer(options)))

export const layerTest = (fake?: FakeAfvalinfolijn): Layer.Layer<Afvalinfolijn> =>
  layerWith({}).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, fakeHttpClient(fake))))
