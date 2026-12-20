/**
 * The `ICalendar` service: the address lookup (the national register, then
 * the municipality's result page) and the calendar files, per source, with
 * every failure typed; and `collectors`, one `WasteCollector` per registry
 * entry for `@kliko/core`'s `Calendar`.
 */
import { type Address, type AddressNotFound, AddressRegister, Collector, CollectorUnavailable, type LocatorUnavailable, PickupSchedule, PickupType, PlainDate, unresolvedSchedule, Upstream } from "@kliko/core"
import * as Arr from "effect/Array"
import type * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import { ICalendarConfig, layer as configLayer, layerConfig, type Options } from "./Config.ts"
import type { UpstreamError } from "./errors.ts"
import { calendar, type CalendarError, type Entry, type Listing } from "./operations/calendar.ts"
import { findAddresses, type FindAddressesError } from "./operations/findAddresses.ts"
import { makePages } from "./operations/pages.ts"
import { makeRequester } from "./operations/request.ts"
import { entries, Entry as RegistryEntry, type Sitebox } from "./Registry.ts"
import * as Retry from "./Retry.ts"
import { fromLabel, labelKey, ScheduleOrder } from "./schemas/PickupType.ts"
import { type FakeSite, fakeHttpClient, fakeRegister } from "./Testing.ts"

export interface Interface {
  /** The address the query names, exactly as typed, if the national register lists that unit and the source's result page knows it. */
  readonly findAddresses: (source: Sitebox, query: Address.AddressQuery) => Effect.Effect<Address.Address, FindAddressesError>
  /** The collections the source's calendar files list for the address in a date range, as far as it has published them. */
  readonly calendar: (source: Sitebox, query: Collector.ScheduleQuery) => Effect.Effect<Listing, CalendarError>
  /**
   * The national address register, asked again only when the source does not know an address in a
   * municipality of the entry's `unlisted` (see {@link toCollector}).
   */
  readonly register: AddressRegister.Interface
}

export class ICalendar extends Context.Service<ICalendar, Interface>()("@kliko/icalendar/ICalendar") {
  /** Live: needs an `HttpClient` and the `AddressRegister`; options from `Config` (`ICALENDAR_*`) with defaults. */
  static get layer(): Layer.Layer<ICalendar, Config.ConfigError, HttpClient.HttpClient | AddressRegister.AddressRegister> {
    return layer
  }
  /** Live with fixed options merged over the defaults. */
  static layerWith(options: Partial<Options>): Layer.Layer<ICalendar, never, HttpClient.HttpClient | AddressRegister.AddressRegister> {
    return layerWith(options)
  }
  /** The real SDK over an in-memory Borsele site and register with these addresses (see `Testing.ts`). */
  static layerTest(fake?: FakeSite): Layer.Layer<ICalendar> {
    return layerTest(fake)
  }
}

export const make: Effect.Effect<Interface, never, HttpClient.HttpClient | ICalendarConfig | AddressRegister.AddressRegister> = Effect.gen(
  function*() {
    const client = yield* HttpClient.HttpClient
    const options = yield* ICalendarConfig
    const policy = yield* Retry.Retry
    const register = yield* AddressRegister.AddressRegister
    const requester = (source: Sitebox) => makeRequester(client, options, policy, source)
    // The lookup's result page is kept for the calendar that follows it (`operations/pages.ts`).
    const pages = yield* makePages(Arr.getSomes(Arr.map(entries, (entry) => Option.fromNullishOr(entry.source))), requester)
    return ICalendar.of({
      findAddresses: (source, query) =>
        findAddresses(source, { ...requester(source), page: (operation, key) => pages.fresh(source, operation, key) }, register)(query),
      calendar: (source, query) =>
        calendar(source, { ...requester(source), page: (operation, key) => pages.get(source, operation, key) })(query),
      register
    })
  }
)

/**
 * The listed collections as a collector's schedules: each name mapped to its
 * type under the entry's own table (`SKIP` names dropped), grouped by type
 * with every day once in date order, the municipality's put-out rule
 * attached where it has one. Pure, so the rules are tested without HTTP.
 */
export const toSchedules = (entry: RegistryEntry, list: ReadonlyArray<Entry>): ReadonlyArray<PickupSchedule> => {
  const typed = Arr.getSomes(
    Arr.map(list, (e) => Option.map(fromLabel(entry.labels, e.summary), (type) => ({ type, label: labelKey(e.summary), date: e.date })))
  )
  const byType = Arr.groupBy(typed, (pickup) => PickupType.key(pickup.type))
  return Arr.sort(
    Arr.map(Record.values(byType), (group): PickupSchedule => {
      const first = Arr.headNonEmpty(group)
      const dates = Arr.dedupe(Arr.sort(Arr.map(group, (pickup) => pickup.date), PlainDate.Order))
      return Option.match(Record.get(entry.putOut, first.label), {
        onNone: () => ({ type: first.type, dates }),
        onSome: (putOut) => ({ type: first.type, dates, putOut })
      })
    }),
    ScheduleOrder
  )
}

/**
 * What a consumer of `@kliko/core` sees when the site or the register fails:
 * whether asking again may help, and a reason without response content. An
 * outage is never reported as "not found" or "no pickups".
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
export const cacheRevision = 3

/**
 * A registry entry as a `WasteCollector`. The site names no municipality:
 * the `Calendar` routes an address here only when PDOK puts it in a
 * municipality this entry serves. An entry without a source serves nothing
 * and refuses if asked anyway (a bug). Where the entry names its municipality
 * in `unlisted` (Borsele, the owner's decision of 18 December 2026), every
 * "not found" is checked against the national register, and the exact unit
 * the register places there is `NotListed` with the entry's reason, never
 * "not found"; a register outage then is `CollectorUnavailable`.
 */
export const toCollector = (entry: RegistryEntry, api: Interface): Collector.WasteCollector => {
  const unavailable = (e: UpstreamError | LocatorUnavailable) => Effect.fail(toUnavailable(entry.name, e))
  const upstream = { TransportError: unavailable, UpstreamHttpError: unavailable, UpstreamDecodeError: unavailable }
  const base = {
    id: entry.id,
    cacheVersion: Collector.cacheVersion(cacheRevision, RegistryEntry, entry),
    name: entry.name,
    coverage: { served: entry.served, excluded: entry.excluded, unlisted: entry.unlisted },
    attribution: entry.attribution
  }
  const unlisted = (query: Address.AddressQuery) =>
  <A>(find: Effect.Effect<A, AddressNotFound | CollectorUnavailable>) =>
    Arr.match(entry.unlisted, {
      onEmpty: () => find,
      onNonEmpty: ([first]) => Collector.confirmUnlisted({ collector: entry.name, unlisted: first, register: api.register })(query)(find)
    })
  const source = entry.source
  if (source === null) {
    const refused = new CollectorUnavailable({ collector: entry.name, transient: false, reason: "switchedOff", detail: "Kliko does not answer for this municipality" })
    return { ...base, findAddresses: () => Effect.fail(refused), schedules: () => Effect.fail(refused) }
  }
  return {
    ...base,
    findAddresses: (query) =>
      unlisted(query)(
        api.findAddresses(source, query).pipe(Effect.map(Arr.of), Effect.catchTags({ ...upstream, LocatorUnavailable: unavailable }))
      ),
    schedules: (query) =>
      api.calendar(source, query).pipe(
        Effect.map((listing) =>
          listing.noDaysPublished && source.noDaysPublished !== undefined
            ? [unresolvedSchedule(PickupType.PickupType.cases.Unknown.make({ text: source.noDaysPublished }), "no_days_published")]
            : toSchedules(entry, listing.entries)
        ),
        Effect.tap((schedules) => {
          const unknown = Arr.filter(schedules, (s) => PickupType.PickupType.guards.Unknown(s.type))
          return Arr.isReadonlyArrayNonEmpty(unknown)
            ? Effect.logDebug("icalendar events with an unmapped name").pipe(
              Effect.annotateLogs({ collector: entry.id, unmapped: unknown.length })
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
 * The municipal calendar sites as collectors for `Calendar.layer`: one per
 * registry entry. An entry that serves nothing (Goes, Edam-Volendam) only
 * says why Kliko leaves its municipality out; it is never asked about an address.
 */
export const collectors: Effect.Effect<Arr.NonEmptyReadonlyArray<Collector.WasteCollector>, never, ICalendar> = Effect.map(
  Effect.service(ICalendar),
  (sdk) => Arr.map(entries, (entry) => toCollector(entry, sdk))
)

export const layer: Layer.Layer<ICalendar, Config.ConfigError, HttpClient.HttpClient | AddressRegister.AddressRegister> = Layer
  .effect(ICalendar, make).pipe(Layer.provide(layerConfig))

export const layerWith = (
  options: Partial<Options>
): Layer.Layer<ICalendar, never, HttpClient.HttpClient | AddressRegister.AddressRegister> =>
  Layer.effect(ICalendar, make).pipe(Layer.provide(configLayer(options)))

export const layerTest = (fake?: FakeSite): Layer.Layer<ICalendar> =>
  layerWith({}).pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, fakeHttpClient(fake))),
    Layer.provide(fakeRegister(fake))
  )
