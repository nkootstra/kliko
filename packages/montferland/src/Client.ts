/**
 * The `Montferland` service: the address lookup and the calendar over the
 * Montferland app API, with every failure typed; and `collectors`, one
 * `WasteCollector` per registry entry for `@kliko/core`'s `Calendar`.
 */
import { type Address, Collector, CollectorUnavailable, PickupSchedule, PickupType, PlainDate, Upstream } from "@kliko/core"
import * as Arr from "effect/Array"
import type * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as Redacted from "effect/Redacted"
import { layer as configLayer, layerConfig, MontferlandConfig, type Options } from "./Config.ts"
import type { MontferlandError, NotConfigured, NotPublished } from "./errors.ts"
import { calendar, type CalendarError } from "./operations/calendar.ts"
import { findAddresses, type FindAddressesError } from "./operations/findAddresses.ts"
import { makeRequester } from "./operations/request.ts"
import { entries, type Entry as RegistryEntry } from "./Registry.ts"
import * as Retry from "./Retry.ts"
import * as MontferlandPickupType from "./schemas/PickupType.ts"
import type { Entry } from "./schemas/Wire.ts"
import { FAKE_API_KEY, type FakeMontferland, fakeHttpClient } from "./Testing.ts"

export interface Interface {
  /** Whether an API key is set; without one nothing is asked and the collectors are withdrawn. */
  readonly configured: boolean
  /** The address the query names, exactly as typed, if the API knows that unit. */
  readonly findAddresses: (query: Address.AddressQuery) => Effect.Effect<Address.Address, FindAddressesError>
  /** The API's entries (a day and a fraction number) for the address in a date range, as far as it lists them. */
  readonly calendar: (query: Collector.ScheduleQuery) => Effect.Effect<ReadonlyArray<Entry>, CalendarError>
}

export class Montferland extends Context.Service<Montferland, Interface>()("@kliko/montferland/Montferland") {
  /** Live: needs an `HttpClient`; options from `Config` (`MONTFERLAND_*`) with defaults. */
  static get layer(): Layer.Layer<Montferland, Config.ConfigError, HttpClient.HttpClient> {
    return layer
  }
  /** Live with fixed options merged over the defaults. */
  static layerWith(options: Partial<Options>): Layer.Layer<Montferland, never, HttpClient.HttpClient> {
    return layerWith(options)
  }
  /** The real SDK over an in-memory API with these addresses (see `Testing.ts`). */
  static layerTest(fake?: FakeMontferland): Layer.Layer<Montferland> {
    return layerTest(fake)
  }
}

export const make: Effect.Effect<Interface, never, HttpClient.HttpClient | MontferlandConfig> = Effect.gen(function*() {
  const client = yield* HttpClient.HttpClient
  const options = yield* MontferlandConfig
  const policy = yield* Retry.Retry
  const request = makeRequester(client, options, policy)
  return Montferland.of({
    configured: Option.isSome(options.apiKey),
    findAddresses: findAddresses(request),
    calendar: calendar(request)
  })
})

/**
 * The API's entries as a collector's schedules: each fraction mapped under the
 * entry's own table (a skipped fraction dropped), grouped by type with every
 * day once in date order, the collector's put-out rule attached where it has
 * one. Pure, so the rules are tested without HTTP.
 */
export const toSchedules = (entry: RegistryEntry, list: ReadonlyArray<Entry>): ReadonlyArray<PickupSchedule> => {
  const typed = Arr.getSomes(
    Arr.map(list, (e) =>
      Option.map(MontferlandPickupType.fromFraction(entry.fractions, e.fraction), (type) => ({ type, fraction: String(e.fraction), date: e.date })))
  )
  const byType = Arr.groupBy(typed, (pickup) => PickupType.key(pickup.type))
  return Arr.sort(
    Arr.map(Record.values(byType), (group): PickupSchedule => {
      const first = Arr.headNonEmpty(group)
      const dates = Arr.dedupe(Arr.sort(Arr.map(group, (pickup) => pickup.date), PlainDate.Order))
      return Option.match(Record.get(entry.putOut, first.fraction), {
        onNone: () => ({ type: first.type, dates }),
        onSome: (putOut) => ({ type: first.type, dates, putOut })
      })
    }),
    MontferlandPickupType.ScheduleOrder
  )
}

/** Why a municipality is answered as not covered when no API key is set. */
export const NOT_CONFIGURED = "Kliko has paused answers from this collector for now."

/**
 * What a consumer of `@kliko/core` sees when the API fails: whether asking
 * again may help, and a reason without response content. An outage or a
 * refused key is never reported as "not found" or "no pickups".
 */
export const toUnavailable = (collector: string, error: MontferlandError | NotPublished): CollectorUnavailable =>
  Match.valueTags(error, {
    NotConfigured: () => new CollectorUnavailable({ collector, transient: false, detail: "switched off: no API key" }),
    NotPublished: (e) => new CollectorUnavailable({ collector, transient: false, detail: `${e.operation}: no day from today is listed yet` }),
    TransportError: (e) => Upstream.toUnavailable(collector, e),
    UpstreamHttpError: (e) => Upstream.toUnavailable(collector, e),
    UpstreamDecodeError: (e) => Upstream.toUnavailable(collector, e)
  })

/**
 * A registry entry as a `WasteCollector`. The API names no municipality: the
 * `Calendar` routes an address here only when PDOK puts it in a municipality
 * this entry serves, and the API confirms the exact unit.
 */
export const toCollector = (entry: RegistryEntry, api: Interface): Collector.WasteCollector => {
  const unavailable = (e: MontferlandError | NotPublished) => Effect.fail(toUnavailable(entry.name, e))
  const upstream = {
    TransportError: unavailable,
    UpstreamHttpError: unavailable,
    UpstreamDecodeError: unavailable,
    NotConfigured: (e: NotConfigured) => unavailable(e)
  }
  return {
    id: entry.id,
    name: entry.name,
    coverage: { served: entry.served, excluded: entry.excluded },
    attribution: entry.attribution,
    findAddresses: (query) => api.findAddresses(query).pipe(Effect.map(Arr.of), Effect.catchTags(upstream)),
    schedules: (query) =>
      api.calendar(query).pipe(
        Effect.catchTag("NotPublished", unavailable),
        Effect.map((list) => toSchedules(entry, list)),
        Effect.tap((schedules) => {
          const unknown = Arr.filter(schedules, (s) => PickupType.PickupType.guards.Unknown(s.type))
          return Arr.isReadonlyArrayNonEmpty(unknown)
            ? Effect.logDebug("montferland entries with an unmapped fraction").pipe(
              Effect.annotateLogs({ collector: entry.id, fractions: Arr.map(unknown, (s) => PickupType.key(s.type)).join(", ") })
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

/**
 * Montferland as collectors for `Calendar.layer`: one per registry entry.
 * Without an API key every one is withdrawn: its municipalities are answered
 * as not covered and nothing is asked.
 */
export const collectors: Effect.Effect<Arr.NonEmptyReadonlyArray<Collector.WasteCollector>, never, Montferland> = Effect.map(
  Effect.service(Montferland),
  (sdk) =>
    Arr.map(entries, (entry) => {
      const collector = toCollector(entry, sdk)
      return sdk.configured ? collector : Collector.withdraw(collector, NOT_CONFIGURED)
    })
)

export const layer: Layer.Layer<Montferland, Config.ConfigError, HttpClient.HttpClient> = Layer.effect(Montferland, make).pipe(
  Layer.provide(layerConfig)
)

export const layerWith = (options: Partial<Options>): Layer.Layer<Montferland, never, HttpClient.HttpClient> =>
  Layer.effect(Montferland, make).pipe(Layer.provide(configLayer(options)))

/** The real SDK over the fake, with the fake's API key set. */
export const layerTest = (fake?: FakeMontferland): Layer.Layer<Montferland> =>
  layerWith({ apiKey: Option.some(Redacted.make(FAKE_API_KEY)) }).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, fakeHttpClient(fake))))
