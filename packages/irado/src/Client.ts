/**
 * The `Irado` service: the endpoint's operations, with every upstream failure
 * typed; and `collectors`, one `WasteCollector` per registry entry (Irado in
 * Schiedam and Vlaardingen) for `@kliko/core`'s
 * `Calendar`.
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
import { IradoConfig, layer as configLayer, layerConfig, type Options } from "./Config.ts"
import { type UpstreamError } from "./errors.ts"
import { calendar, type CalendarError } from "./operations/calendar.ts"
import { findAddresses, type FindAddressesError } from "./operations/findAddresses.ts"
import { makeAnswers } from "./operations/answers.ts"
import { makeRequester } from "./operations/request.ts"
import { entries, Entry as RegistryEntry } from "./Registry.ts"
import * as Retry from "./Retry.ts"
import * as IradoPickupType from "./schemas/PickupType.ts"
import type { Entry } from "./schemas/Wire.ts"
import { type FakeIrado, fakeHttpClient } from "./Testing.ts"

export interface Interface {
  /** The address the query names, exactly as typed, if Irado knows it. */
  readonly findAddresses: (query: Address.AddressQuery) => Effect.Effect<Address.Address, FindAddressesError>
  /** Irado's entries (a day and a stream name) for the address in a date range, as far as Irado has published them. */
  readonly calendar: (query: Collector.ScheduleQuery) => Effect.Effect<ReadonlyArray<Entry>, CalendarError>
}

export class Irado extends Context.Service<Irado, Interface>()("@kliko/irado/Irado") {
  /** Live: needs an `HttpClient`; options from `Config` (`IRADO_*`) with defaults. */
  static get layer(): Layer.Layer<Irado, Config.ConfigError, HttpClient.HttpClient> {
    return layer
  }
  /** Live with fixed options merged over the defaults. */
  static layerWith(options: Partial<Options>): Layer.Layer<Irado, never, HttpClient.HttpClient> {
    return layerWith(options)
  }
  /** The real SDK over an in-memory Irado with these addresses (see `Testing.ts`). */
  static layerTest(irado?: FakeIrado): Layer.Layer<Irado> {
    return layerTest(irado)
  }
}

export const make: Effect.Effect<Interface, never, HttpClient.HttpClient | IradoConfig> = Effect.gen(function*() {
  const request = makeRequester(yield* HttpClient.HttpClient, yield* IradoConfig, yield* Retry.Retry)
  const answers = yield* makeAnswers(request)
  return Irado.of({ findAddresses: findAddresses(request, answers), calendar: calendar(answers) })
})

/**
 * Irado's entries as a collector's schedules: each stream name mapped to its
 * type, grouped by type with every day once in date order, the
 * municipality's put-out rule attached where Irado states one. Pure, so the
 * rules are tested without HTTP.
 */
export const toSchedules = (entry: RegistryEntry, list: ReadonlyArray<Entry>): ReadonlyArray<PickupSchedule> => {
  const typed = Arr.map(list, (e) => ({ type: IradoPickupType.fromCode(e.type), code: e.type, date: e.date }))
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
    IradoPickupType.ScheduleOrder
  )
}

/**
 * What a consumer of `@kliko/core` sees when Irado fails: whether asking
 * again may help, and a reason without response content. An outage or a
 * block page is never reported as "not found" or "no pickups".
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
 * A registry entry as a `WasteCollector`. Irado's answer names no
 * municipality: the `Calendar` routes an address here only when PDOK puts it
 * in the municipality this entry serves, and Irado then confirms the exact
 * address (letter and addition included) exists.
 */
export const toCollector = (entry: RegistryEntry, api: Interface): Collector.WasteCollector => {
  const unavailable = (e: UpstreamError) => Effect.fail(toUnavailable(entry.name, e))
  const upstream = { TransportError: unavailable, UpstreamHttpError: unavailable, UpstreamDecodeError: unavailable }
  return {
    id: entry.id,
    cacheVersion: Collector.cacheVersion(cacheRevision, RegistryEntry, entry),
    name: entry.name,
    // No history across New Year: in January an address with no day at all is unknown, never "no pickups".
    emptyInJanuary: `${entry.name}: nog geen ophaaldagen voor dit adres`,
    coverage: { served: entry.served, excluded: entry.excluded },
    attribution: entry.attribution,
    findAddresses: (query) => api.findAddresses(query).pipe(Effect.map(Arr.of), Effect.catchTags(upstream)),
    schedules: (query) =>
      api.calendar(query).pipe(
        Effect.map((list) => toSchedules(entry, list)),
        Effect.tap((schedules) => {
          const unknown = Arr.filter(schedules, (s) => PickupType.PickupType.guards.Unknown(s.type))
          return Arr.isReadonlyArrayNonEmpty(unknown)
            ? Effect.logDebug("irado entries with an unmapped stream").pipe(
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

/** Irado as collectors for `Calendar.layer`: one per registry entry. */
export const collectors: Effect.Effect<Arr.NonEmptyReadonlyArray<Collector.WasteCollector>, never, Irado> = Effect.map(
  Effect.service(Irado),
  (sdk) => Arr.map(entries, (entry) => toCollector(entry, sdk))
)

export const layer: Layer.Layer<Irado, Config.ConfigError, HttpClient.HttpClient> = Layer.effect(Irado, make).pipe(
  Layer.provide(layerConfig)
)

export const layerWith = (options: Partial<Options>): Layer.Layer<Irado, never, HttpClient.HttpClient> =>
  Layer.effect(Irado, make).pipe(Layer.provide(configLayer(options)))

export const layerTest = (irado?: FakeIrado): Layer.Layer<Irado> =>
  layerWith({}).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, fakeHttpClient(irado))))
