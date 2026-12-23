/**
 * The `DeAfvalApp` service: the address lookup (against the national
 * register) and the data service's calendar, with every failure typed; and
 * `collectors`, one `WasteCollector` per registry entry for `@kliko/core`'s
 * `Calendar`.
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
import { DeAfvalAppConfig, layer as configLayer, layerConfig, type Options } from "./Config.ts"
import { type UpstreamError } from "./errors.ts"
import { calendar, type CalendarError } from "./operations/calendar.ts"
import { findAddresses, type FindAddressesError } from "./operations/findAddresses.ts"
import { makeAnswers } from "./operations/answers.ts"
import { makeRequester } from "./operations/request.ts"
import { entries, Entry as RegistryEntry } from "./Registry.ts"
import * as Retry from "./Retry.ts"
import * as DeAfvalAppPickupType from "./schemas/PickupType.ts"
import { type FakeDeAfvalApp, fakeHttpClient, fakeRegister } from "./Testing.ts"
import type { Entry } from "./schemas/Wire.ts"

export interface Interface {
  /** The address the query names, exactly as typed, if the national register lists that unit and DeAfvalApp knows it (see `findAddresses`). */
  readonly findAddresses: (query: Address.AddressQuery) => Effect.Effect<Address.Address, FindAddressesError>
  /** DeAfvalApp's entries (a day and a code) for the address in a date range, as far as it has published them. */
  readonly calendar: (query: Collector.ScheduleQuery) => Effect.Effect<ReadonlyArray<Entry>, CalendarError>
}

export class DeAfvalApp extends Context.Service<DeAfvalApp, Interface>()("@kliko/deafvalapp/DeAfvalApp") {
  /** Live: needs an `HttpClient` and the `AddressRegister`; options from `Config` (`DEAFVALAPP_*`) with defaults. */
  static get layer(): Layer.Layer<DeAfvalApp, Config.ConfigError, HttpClient.HttpClient | AddressRegister.AddressRegister> {
    return layer
  }
  /** Live with fixed options merged over the defaults. */
  static layerWith(options: Partial<Options>): Layer.Layer<DeAfvalApp, never, HttpClient.HttpClient | AddressRegister.AddressRegister> {
    return layerWith(options)
  }
  /** The real SDK over an in-memory DeAfvalApp and register with these addresses (see `Testing.ts`). */
  static layerTest(fake?: FakeDeAfvalApp): Layer.Layer<DeAfvalApp> {
    return layerTest(fake)
  }
}

export const make: Effect.Effect<Interface, never, HttpClient.HttpClient | DeAfvalAppConfig | AddressRegister.AddressRegister> = Effect.gen(
  function*() {
    const request = makeRequester(yield* HttpClient.HttpClient, yield* DeAfvalAppConfig, yield* Retry.Retry)
    const answers = yield* makeAnswers(request)
    return DeAfvalApp.of({
      findAddresses: findAddresses(request, answers, yield* AddressRegister.AddressRegister),
      calendar: calendar(answers)
    })
  }
)

/**
 * DeAfvalApp's entries as a collector's schedules: each code mapped to its
 * type under the entry's own table (`SKIP` codes dropped), grouped by type with every day once in date order,
 * the collector's put-out rule attached where it has one. Pure, so the rules
 * are tested without HTTP.
 */
export const toSchedules = (entry: RegistryEntry, list: ReadonlyArray<Entry>): ReadonlyArray<PickupSchedule> => {
  const typed = Arr.getSomes(
    Arr.map(list, (e) => Option.map(DeAfvalAppPickupType.fromCode(entry.codes, e.code), (type) => ({ type, code: e.code, date: e.date })))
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
    DeAfvalAppPickupType.ScheduleOrder
  )
}

/**
 * What a consumer of `@kliko/core` sees when DeAfvalApp or the register
 * fails: whether asking again may help, and a reason without response
 * content. An outage is never reported as "not found" or "no pickups".
 */
export const toUnavailable = (collector: string, error: UpstreamError | LocatorUnavailable): CollectorUnavailable =>
  Match.valueTags(error, {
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
 * A registry entry as a `WasteCollector`. DeAfvalApp names no municipality:
 * the `Calendar` routes an address here only when PDOK puts it in a
 * municipality this entry serves, and the national register confirms the
 * exact address (letter and addition included) exists.
 */
export const toCollector = (entry: RegistryEntry, api: Interface): Collector.WasteCollector => {
  const unavailable = (e: UpstreamError | LocatorUnavailable) => Effect.fail(toUnavailable(entry.name, e))
  const upstream = { TransportError: unavailable, UpstreamHttpError: unavailable, UpstreamDecodeError: unavailable }
  return {
    id: entry.id,
    cacheVersion: Collector.cacheVersion(cacheRevision, RegistryEntry, entry),
    name: entry.name,
    // No history across New Year: in January an address with no day at all is unknown, never "no pickups".
    emptyInJanuary: `${entry.name}: nog geen ophaaldagen voor dit adres`,
    coverage: { served: entry.served, excluded: entry.excluded },
    attribution: entry.attribution,
    findAddresses: (query) =>
      api.findAddresses(query).pipe(Effect.map(Arr.of), Effect.catchTags({ ...upstream, LocatorUnavailable: unavailable })),
    schedules: (query) =>
      api.calendar(query).pipe(
        Effect.map((list) => toSchedules(entry, list)),
        Effect.tap((schedules) => {
          const unknown = Arr.filter(schedules, (s) => PickupType.PickupType.guards.Unknown(s.type))
          return Arr.isReadonlyArrayNonEmpty(unknown)
            ? Effect.logDebug("deafvalapp entries with an unmapped code").pipe(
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

/**
 * DeAfvalApp as collectors for `Calendar.layer`, one per registry entry.
 */
export const collectors: Effect.Effect<Arr.NonEmptyReadonlyArray<Collector.WasteCollector>, never, DeAfvalApp> = Effect.map(
  Effect.service(DeAfvalApp),
  (sdk) => Arr.map(entries, (entry) => toCollector(entry, sdk))
)

export const layer: Layer.Layer<DeAfvalApp, Config.ConfigError, HttpClient.HttpClient | AddressRegister.AddressRegister> = Layer
  .effect(DeAfvalApp, make).pipe(Layer.provide(layerConfig))

export const layerWith = (
  options: Partial<Options>
): Layer.Layer<DeAfvalApp, never, HttpClient.HttpClient | AddressRegister.AddressRegister> =>
  Layer.effect(DeAfvalApp, make).pipe(Layer.provide(configLayer(options)))

export const layerTest = (fake?: FakeDeAfvalApp): Layer.Layer<DeAfvalApp> =>
  layerWith({}).pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, fakeHttpClient(fake))),
    Layer.provide(fakeRegister(fake))
  )
