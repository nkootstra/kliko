/**
 * The `Reinis` service: the calendar site's operations, with every upstream
 * failure typed; and `collectors`, the one Reinis `WasteCollector` (Nissewaard
 * and Voorne aan Zee) for `@kliko/core`'s `Calendar`.
 */
import { type Address, Collector, CollectorUnavailable, type PickupSchedule, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import type * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import * as Match from "effect/Match"
import * as Record from "effect/Record"
import { layer as configLayer, layerConfig, type Options, ReinisConfig } from "./Config.ts"
import { isTransient, type UpstreamError } from "./errors.ts"
import { calendar, type CalendarError, NO_DATA } from "./operations/calendar.ts"
import { findAddresses, type FindAddressesError, type Found } from "./operations/findAddresses.ts"
import { makeSessions } from "./operations/session.ts"
import { type Registry, registry } from "./Registry.ts"
import * as Retry from "./Retry.ts"
import * as ReinisPickupType from "./schemas/PickupType.ts"
import type { Event } from "./schemas/Wire.ts"
import { type FakeReinis, fakeHttpClient } from "./Testing.ts"

export interface Interface {
  /** The address the query names, exactly as typed, if Reinis knows it, with the municipality Reinis puts it in. */
  readonly findAddresses: (query: Address.AddressQuery) => Effect.Effect<Found, FindAddressesError>
  /** Reinis's events (a day and a stream id) for the address in a date range, as far as Reinis has published them. */
  readonly calendar: (query: Collector.ScheduleQuery) => Effect.Effect<ReadonlyArray<Event>, CalendarError>
}

export class Reinis extends Context.Service<Reinis, Interface>()("@kliko/reinis/Reinis") {
  /** Live: needs an `HttpClient`; options from `Config` (`REINIS_*`) with defaults. */
  static get layer(): Layer.Layer<Reinis, Config.ConfigError, HttpClient.HttpClient> {
    return layer
  }
  /** Live with fixed options merged over the defaults. */
  static layerWith(options: Partial<Options>): Layer.Layer<Reinis, never, HttpClient.HttpClient> {
    return layerWith(options)
  }
  /** The real SDK over an in-memory Reinis with these addresses (see `Testing.ts`). */
  static layerTest(reinis?: FakeReinis): Layer.Layer<Reinis> {
    return layerTest(reinis)
  }
}

export const make: Effect.Effect<Interface, never, HttpClient.HttpClient | ReinisConfig> = Effect.gen(function*() {
  const sessions = makeSessions(yield* HttpClient.HttpClient, yield* ReinisConfig, yield* Retry.Retry)
  return Reinis.of({ findAddresses: findAddresses(sessions), calendar: calendar(sessions) })
})

/**
 * Reinis's events as a collector's schedules: each stream mapped to its type,
 * grouped by type with every day once in date order. Pure, so the rules are
 * tested without HTTP.
 */
export const toSchedules = (events: ReadonlyArray<Event>): ReadonlyArray<PickupSchedule> => {
  const typed = Arr.map(events, (e) => ({ type: ReinisPickupType.fromStream(e.stream), date: e.date }))
  const byType = Arr.groupBy(typed, (pickup) => PickupType.key(pickup.type))
  return Arr.sort(
    Arr.map(Record.values(byType), (group): PickupSchedule => ({
      type: Arr.headNonEmpty(group).type,
      dates: Arr.dedupe(Arr.sort(Arr.map(group, (pickup) => pickup.date), PlainDate.Order))
    })),
    ReinisPickupType.ScheduleOrder
  )
}

/**
 * What a consumer of `@kliko/core` sees when Reinis fails: whether asking
 * again may help, and a reason without response content. An outage, a block
 * page or a changed form is never reported as "not found" or "no pickups".
 */
export const toUnavailable = (collector: string, error: UpstreamError): CollectorUnavailable =>
  new CollectorUnavailable({
    collector,
    // No collection data is Reinis's own "try again later" (its calendar file says so, 503 with
    // Retry-After), not a change Kliko must catch up with. The SDK does not ask again at once.
    transient: isTransient(error) || Match.valueTags(error, {
      TransportError: () => false,
      UpstreamHttpError: () => false,
      UpstreamDecodeError: (e) => e.issue === NO_DATA
    }),
    detail: Match.valueTags(error, {
      TransportError: (e) => `${e.operation}: ${e.reason}`,
      UpstreamHttpError: (e) => `${e.operation}: HTTP ${e.status}`,
      // NO_DATA is the SDK's own fixed wording, never response content.
      UpstreamDecodeError: (e) => e.issue === NO_DATA ? `${e.operation}: no collection data` : `${e.operation}: unreadable response`
    })
  })

/**
 * The registry as a `WasteCollector`: its id, name and coverage come from the
 * registry, and it accepts an address only if Reinis puts it in a
 * municipality the registry serves. Anything else is not this collector's
 * address.
 */
export const toCollector = (entry: Registry, api: Interface): Collector.WasteCollector => {
  const unavailable = (e: UpstreamError) => Effect.fail(toUnavailable(entry.name, e))
  const upstream = { TransportError: unavailable, UpstreamHttpError: unavailable, UpstreamDecodeError: unavailable }
  return {
    id: entry.id,
    name: entry.name,
    coverage: { served: Arr.map(entry.served, (s) => s.municipality), excluded: entry.excluded },
    attribution: entry.attribution,
    findAddresses: (query) =>
      api.findAddresses(query).pipe(
        Effect.catchTags(upstream),
        Effect.flatMap((found) =>
          Arr.some(entry.served, (s) => s.reinisName === found.reinisMunicipality)
            ? Effect.succeed(Arr.of(found.address))
            : Effect.logDebug("reinis address outside the served municipalities").pipe(
              Effect.andThen(Effect.fail(Collector.notFoundFor(query)))
            )
        )
      ),
    schedules: (query) =>
      api.calendar(query).pipe(
        Effect.map(toSchedules),
        Effect.tap((schedules) => {
          const unknown = Arr.filter(schedules, (s) => PickupType.PickupType.guards.Unknown(s.type))
          return Arr.isReadonlyArrayNonEmpty(unknown)
            ? Effect.logDebug("reinis events with an unmapped stream").pipe(
              Effect.annotateLogs({ streams: Arr.map(unknown, (s) => PickupType.key(s.type)).join(", ") })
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

/** Reinis as collectors for `Calendar.layer`: one, for every served municipality. */
export const collectors: Effect.Effect<Arr.NonEmptyReadonlyArray<Collector.WasteCollector>, never, Reinis> = Effect.map(
  Effect.service(Reinis),
  (sdk) => Arr.of(toCollector(registry, sdk))
)

export const layer: Layer.Layer<Reinis, Config.ConfigError, HttpClient.HttpClient> = Layer.effect(Reinis, make).pipe(
  Layer.provide(layerConfig)
)

export const layerWith = (options: Partial<Options>): Layer.Layer<Reinis, never, HttpClient.HttpClient> =>
  Layer.effect(Reinis, make).pipe(Layer.provide(configLayer(options)))

export const layerTest = (reinis?: FakeReinis): Layer.Layer<Reinis> =>
  layerWith({}).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, fakeHttpClient(reinis))))
