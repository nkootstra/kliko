/**
 * The `Straatbeeld` service: per deployment, the address lookup (against the
 * national register, then Straatbeeld) and the calendar, with every failure
 * typed; and `collectors`, one `WasteCollector` per registry entry for
 * `@kliko/core`'s `Calendar`.
 */
import { type Address, AddressRegister, Collector, CollectorUnavailable, type LocatorUnavailable, PickupSchedule, PickupType, PlainDate, Upstream } from "@kliko/core"
import * as Arr from "effect/Array"
import type * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import { layer as configLayer, layerConfig, type Options, StraatbeeldConfig } from "./Config.ts"
import type { NotPublished, UnitUnclear, UpstreamError } from "./errors.ts"
import { makeAnswers } from "./operations/answers.ts"
import { calendar, type CalendarError } from "./operations/calendar.ts"
import { findAddresses, type FindAddressesError } from "./operations/findAddresses.ts"
import { makeRequester } from "./operations/request.ts"
import { entries, Entry as RegistryEntry } from "./Registry.ts"
import * as Retry from "./Retry.ts"
import * as StraatbeeldPickupType from "./schemas/PickupType.ts"
import type { Entry } from "./schemas/Wire.ts"
import { type FakeStraatbeeld, fakeHttpClient, fakeRegister } from "./Testing.ts"

/** One deployment's operations, on its own fixed API host. */
export interface Deployment {
  /** The address the query names, exactly as typed, if the national register lists that unit and Straatbeeld has one calendar for it (see `findAddresses`). */
  readonly findAddresses: (query: Address.AddressQuery) => Effect.Effect<Address.Address, FindAddressesError>
  /** Straatbeeld's entries (a day and a stream name) for the address in a date range, as far as it has published them. */
  readonly calendar: (query: Collector.ScheduleQuery) => Effect.Effect<ReadonlyArray<Entry>, CalendarError>
}

export interface Interface {
  /**
   * A registry entry's deployment, on the entry's own API host. Entries come
   * from the registry (`Registry.ts`), whose hosts are decoded and checked
   * when it loads; nothing a caller or a response says picks a host.
   */
  readonly deployment: (entry: RegistryEntry) => Deployment
}

export class Straatbeeld extends Context.Service<Straatbeeld, Interface>()("@kliko/straatbeeld/Straatbeeld") {
  /** Live: needs an `HttpClient` and the `AddressRegister`; options from `Config` (`STRAATBEELD_*`) with defaults. */
  static get layer(): Layer.Layer<Straatbeeld, Config.ConfigError, HttpClient.HttpClient | AddressRegister.AddressRegister> {
    return layer
  }
  /** Live with fixed options merged over the defaults. */
  static layerWith(options: Partial<Options>): Layer.Layer<Straatbeeld, never, HttpClient.HttpClient | AddressRegister.AddressRegister> {
    return layerWith(options)
  }
  /** The real SDK over an in-memory Straatbeeld and register with these addresses (see `Testing.ts`). */
  static layerTest(fake?: FakeStraatbeeld): Layer.Layer<Straatbeeld> {
    return layerTest(fake)
  }
}

export const make: Effect.Effect<Interface, never, HttpClient.HttpClient | StraatbeeldConfig | AddressRegister.AddressRegister> = Effect.gen(
  function*() {
    const client = yield* HttpClient.HttpClient
    const options = yield* StraatbeeldConfig
    const policy = yield* Retry.Retry
    const register = yield* AddressRegister.AddressRegister
    const requester = (host: string) => makeRequester(client, host, options, policy)
    // One store of kept answers for the service, keyed by host too, so a lookup's answers reach the calendar that follows.
    const answersAt = yield* makeAnswers(requester)
    return Straatbeeld.of({
      deployment: (entry) => {
        const answers = answersAt(entry.host)
        return { findAddresses: findAddresses(requester(entry.host), answers, register), calendar: calendar(answers) }
      }
    })
  }
)

/**
 * Straatbeeld's entries as a collector's schedules: each stream name mapped to
 * its type under the entry's own table (`SKIP` names dropped), grouped by type
 * with every day once in date order, the collector's put-out rule attached
 * where it has one. Pure, so the rules are tested without HTTP.
 */
export const toSchedules = (entry: RegistryEntry, list: ReadonlyArray<Entry>): ReadonlyArray<PickupSchedule> => {
  const typed = Arr.getSomes(
    Arr.map(list, (e) => Option.map(StraatbeeldPickupType.fromName(entry.names, e.name), (type) => ({ type, name: e.name, date: e.date })))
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
    StraatbeeldPickupType.ScheduleOrder
  )
}

/** Kliko's fixed wording for a unit Straatbeeld gives other days than its bare number (`UnitUnclear`). */
export const UNIT_UNCLEAR = "the unit's calendar differs from its house number's"

/**
 * What a consumer of `@kliko/core` sees when Straatbeeld or the register
 * fails: whether asking again may help, and a reason without response
 * content. An outage is never reported as "not found" or "no pickups".
 */
export const toUnavailable = (collector: string, error: UpstreamError | LocatorUnavailable | NotPublished | UnitUnclear): CollectorUnavailable =>
  Match.valueTags(error, {
    NotPublished: (e) => new CollectorUnavailable({ collector, transient: false, reason: "notPublished", detail: `${e.operation}: no day from today is published yet` }),
    UnitUnclear: (e) =>
      new CollectorUnavailable({ collector, transient: false, reason: "unitUnclear", detail: `${e.operation}: ${UNIT_UNCLEAR}` }),
    TransportError: (e) => Upstream.toUnavailable(collector, e),
    UpstreamHttpError: (e) => Upstream.toUnavailable(collector, e),
    UpstreamDecodeError: (e) => Upstream.toUnavailable(collector, e),
    LocatorUnavailable: (e) => new CollectorUnavailable({ collector, transient: e.transient, reason: e.reason, detail: `address register: ${e.detail}` })
  })

/**
 * The revision of this SDK's reading of the upstream: bump it when the same upstream answer would give another
 * address or schedule (a code table, a date rule, an address id format). With the registry entry it makes each
 * collector's cache version, so answers stored under the old reading are never read again.
 * `apps/mcp/test/cacheRevision.test.ts` fails until a change to this SDK's sources is recorded.
 */
export const cacheRevision = 2

/**
 * A registry entry as a `WasteCollector`. Straatbeeld names no municipality:
 * the `Calendar` routes an address here only when PDOK puts it in a
 * municipality this entry serves, and the national register confirms the
 * exact address exists.
 */
export const toCollector = (entry: RegistryEntry, api: Interface): Collector.WasteCollector => {
  const deployment = api.deployment(entry)
  const unavailable = (e: UpstreamError | LocatorUnavailable | NotPublished | UnitUnclear) => Effect.fail(toUnavailable(entry.name, e))
  const upstream = { TransportError: unavailable, UpstreamHttpError: unavailable, UpstreamDecodeError: unavailable, UnitUnclear: unavailable }
  return {
    id: entry.id,
    cacheVersion: Collector.cacheVersion(cacheRevision, RegistryEntry, entry),
    name: entry.name,
    coverage: { served: entry.served, excluded: entry.excluded },
    attribution: entry.attribution,
    findAddresses: (query) =>
      deployment.findAddresses(query).pipe(Effect.map(Arr.of), Effect.catchTags({ ...upstream, LocatorUnavailable: unavailable })),
    schedules: (query) =>
      deployment.calendar(query).pipe(
        Effect.catchTag("NotPublished", unavailable),
        Effect.map((list) => toSchedules(entry, list)),
        Effect.tap((schedules) => {
          const unknown = Arr.filter(schedules, (s) => PickupType.PickupType.guards.Unknown(s.type))
          return Arr.isReadonlyArrayNonEmpty(unknown)
            ? Effect.logDebug("straatbeeld entries with an unmapped stream").pipe(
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

/**
 * Straatbeeld as collectors for `Calendar.layer`: one per registry entry. An
 * entry that serves nothing (Drimmelen, while Kliko checks its calendar)
 * only says why Kliko leaves its municipality out; it is never asked about an
 * address.
 */
export const collectors: Effect.Effect<Arr.NonEmptyReadonlyArray<Collector.WasteCollector>, never, Straatbeeld> = Effect.map(
  Effect.service(Straatbeeld),
  (sdk) => Arr.map(entries, (entry) => toCollector(entry, sdk))
)

export const layer: Layer.Layer<Straatbeeld, Config.ConfigError, HttpClient.HttpClient | AddressRegister.AddressRegister> = Layer
  .effect(Straatbeeld, make).pipe(Layer.provide(layerConfig))

export const layerWith = (
  options: Partial<Options>
): Layer.Layer<Straatbeeld, never, HttpClient.HttpClient | AddressRegister.AddressRegister> =>
  Layer.effect(Straatbeeld, make).pipe(Layer.provide(configLayer(options)))

export const layerTest = (fake?: FakeStraatbeeld): Layer.Layer<Straatbeeld> =>
  layerWith({}).pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, fakeHttpClient(fake))),
    Layer.provide(fakeRegister(fake))
  )
