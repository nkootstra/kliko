/**
 * The `Montferland` service: the address lookup and the calendar over
 * Montferland's digital afvalwijzer, with every failure typed; and
 * `collectors`, one `WasteCollector` per registry entry for `@kliko/core`'s
 * `Calendar`.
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
import { layer as configLayer, layerConfig, MontferlandConfig, type Options } from "./Config.ts"
import type { MontferlandError, NotPublished } from "./errors.ts"
import { calendar, type CalendarError } from "./operations/calendar.ts"
import { findAddresses, type FindAddressesError } from "./operations/findAddresses.ts"
import { makeSessions } from "./operations/session.ts"
import { entries, Entry as RegistryEntry } from "./Registry.ts"
import * as Retry from "./Retry.ts"
import * as MontferlandPickupType from "./schemas/PickupType.ts"
import type { Day } from "./schemas/Pdf.ts"
import { type FakeMontferland, fakeHttpClient } from "./Testing.ts"

export interface Interface {
  /** The address the query names, exactly as typed, if the afvalwijzer knows that unit. */
  readonly findAddresses: (query: Address.AddressQuery) => Effect.Effect<Address.Address, FindAddressesError>
  /** The printed days (a day and a stream's name) for the address in a date range, as far as the calendar lists them. */
  readonly calendar: (query: Collector.ScheduleQuery) => Effect.Effect<ReadonlyArray<Day>, CalendarError>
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
  /** The real SDK over an in-memory afvalwijzer with these homes (see `Testing.ts`). */
  static layerTest(fake?: FakeMontferland): Layer.Layer<Montferland> {
    return layerTest(fake)
  }
}

export const make: Effect.Effect<Interface, never, HttpClient.HttpClient | MontferlandConfig> = Effect.gen(function*() {
  const client = yield* HttpClient.HttpClient
  const options = yield* MontferlandConfig
  const policy = yield* Retry.Retry
  const sessions = makeSessions(client, options, policy)
  return Montferland.of({
    findAddresses: findAddresses(sessions),
    calendar: calendar(sessions)
  })
})

/**
 * The printed days as a collector's schedules: each name mapped under the
 * entry's own table (a skipped name dropped), grouped by type with every day
 * once in date order, the collector's put-out rule attached where it has one.
 * Pure, so the rules are tested without HTTP.
 */
export const toSchedules = (entry: RegistryEntry, list: ReadonlyArray<Day>): ReadonlyArray<PickupSchedule> => {
  const typed = Arr.getSomes(
    Arr.map(list, (day) => Option.map(MontferlandPickupType.fromName(entry.names, day.name), (type) => ({ type, name: day.name, date: day.date })))
  )
  const byType = Arr.groupBy(typed, (pickup) => PickupType.key(pickup.type))
  return Arr.sort(
    Arr.map(Record.values(byType), (group): PickupSchedule => {
      const first = Arr.headNonEmpty(group)
      const dates = Arr.dedupe(Arr.sort(Arr.map(group, (pickup) => pickup.date), PlainDate.Order))
      return Option.match(Record.get(entry.putOut, first.name), {
        onNone: () => ({ type: first.type, dates }),
        onSome: (putOut) => ({ type: first.type, dates, putOut })
      })
    }),
    MontferlandPickupType.ScheduleOrder
  )
}

/**
 * What a consumer of `@kliko/core` sees when the afvalwijzer fails: whether
 * asking again may help, and a reason without response content. An outage or
 * a changed page is never reported as "not found" or "no pickups".
 */
export const toUnavailable = (collector: string, error: MontferlandError | NotPublished): CollectorUnavailable =>
  Match.valueTags(error, {
    NotPublished: (e) => new CollectorUnavailable({ collector, transient: false, reason: "notPublished", detail: `${e.operation}: no day is published for this address yet` }),
    TransportError: (e) => Upstream.toUnavailable(collector, e),
    UpstreamHttpError: (e) => Upstream.toUnavailable(collector, e),
    UpstreamDecodeError: (e) => Upstream.toUnavailable(collector, e)
  })

/**
 * The revision of this SDK's reading of the upstream: bump it when the same upstream answer would give another
 * address or schedule (a code table, a date rule, an address id format). With the registry entry it makes each
 * collector's cache version, so answers stored under the old reading are never read again.
 * `apps/mcp/test/cacheRevision.test.ts` fails until a change to this SDK's sources is recorded.
 */
export const cacheRevision = 1

/**
 * A registry entry as a `WasteCollector`. The site names no municipality: the
 * `Calendar` routes an address here only when PDOK puts it in a municipality
 * this entry serves, and the site confirms the exact unit.
 */
export const toCollector = (entry: RegistryEntry, api: Interface): Collector.WasteCollector => {
  const unavailable = (e: MontferlandError | NotPublished) => Effect.fail(toUnavailable(entry.name, e))
  const upstream = {
    TransportError: unavailable,
    UpstreamHttpError: unavailable,
    UpstreamDecodeError: unavailable
  }
  return {
    id: entry.id,
    cacheVersion: Collector.cacheVersion(cacheRevision, RegistryEntry, entry),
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
            ? Effect.logDebug("montferland days with an unmapped name").pipe(
              Effect.annotateLogs({ collector: entry.id, names: Arr.map(unknown, (s) => PickupType.key(s.type)).join(", ") })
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

/** Montferland as collectors for `Calendar.layer`: one per registry entry. */
export const collectors: Effect.Effect<Arr.NonEmptyReadonlyArray<Collector.WasteCollector>, never, Montferland> = Effect.map(
  Effect.service(Montferland),
  (sdk) => Arr.map(entries, (entry) => toCollector(entry, sdk))
)

export const layer: Layer.Layer<Montferland, Config.ConfigError, HttpClient.HttpClient> = Layer.effect(Montferland, make).pipe(
  Layer.provide(layerConfig)
)

export const layerWith = (options: Partial<Options>): Layer.Layer<Montferland, never, HttpClient.HttpClient> =>
  Layer.effect(Montferland, make).pipe(Layer.provide(configLayer(options)))

/** The real SDK over the fake afvalwijzer. */
export const layerTest = (fake?: FakeMontferland): Layer.Layer<Montferland> =>
  layerWith({}).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, fakeHttpClient(fake))))
