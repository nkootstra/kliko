/**
 * The `MijnAfvalwijzer` service: the site's operations, with every upstream
 * failure typed; and `collectors`, one `WasteCollector` per registry entry,
 * for `@kliko/core`'s `Calendar`.
 */
import { type Address, AddressRegister, Collector, CollectorUnavailable, type LocatorUnavailable, type Municipality, type PickupSchedule, Testing, Upstream } from "@kliko/core"
import * as Arr from "effect/Array"
import type * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import { layer as configLayer, layerConfig, MijnAfvalwijzerConfig, type Options } from "./Config.ts"
import { type UpstreamError } from "./errors.ts"
import { findAddresses, type FindAddressesError, type FindOptions } from "./operations/findAddresses.ts"
import { makeReader, type Reader } from "./operations/request.ts"
import { schedules, type SchedulesError } from "./operations/schedules.ts"
import { Entry, entries } from "./Registry.ts"
import * as Retry from "./Retry.ts"
import { type FakeSite, fakeHttpClient } from "./Testing.ts"

/** The site's operations, with one registry entry's waste-type rules. */
export interface EntryApi {
  /** The address the query names, exactly as typed, if the site knows it. */
  readonly findAddresses: (
    query: Address.AddressQuery,
    options?: FindOptions
  ) => Effect.Effect<Arr.NonEmptyReadonlyArray<Address.Address>, FindAddressesError>
  /** The address's pickups in a date range, as far as the page publishes them. */
  readonly schedules: (query: Collector.ScheduleQuery) => Effect.Effect<ReadonlyArray<PickupSchedule>, SchedulesError>
}

export interface Interface {
  /** The API for a registry entry. The host is fixed; entries add only their own type rules. */
  readonly forEntry: (entry: Entry) => EntryApi
  /**
   * The national address register, asked by postcode only, for an entry whose
   * calendar lists some addresses only (`unlisted`): it tells a real address
   * the site does not know from one that does not exist.
   */
  readonly register: AddressRegister.Interface
}

export class MijnAfvalwijzer
  extends Context.Service<MijnAfvalwijzer, Interface>()("@kliko/mijnafvalwijzer/MijnAfvalwijzer")
{
  /** Live: needs an `HttpClient` and the `AddressRegister`; options from `Config` (`MIJNAFVALWIJZER_*`) with defaults. */
  static get layer(): Layer.Layer<MijnAfvalwijzer, Config.ConfigError, HttpClient.HttpClient | AddressRegister.AddressRegister> {
    return layer
  }
  /** Live with fixed options merged over the defaults. */
  static layerWith(
    options: Partial<Options>
  ): Layer.Layer<MijnAfvalwijzer, never, HttpClient.HttpClient | AddressRegister.AddressRegister> {
    return layerWith(options)
  }
  /**
   * The real SDK over an in-memory site with these pages (see `Testing.ts`),
   * and an in-memory address register with these postcodes (default: none).
   */
  static layerTest(
    site?: FakeSite,
    register?: Readonly<Record<string, ReadonlyArray<AddressRegister.RegisteredAddress>>>
  ): Layer.Layer<MijnAfvalwijzer> {
    return layerTest(site, register)
  }
}

/**
 * How long a decoded page is reused. A lookup and the calendar that follows
 * it read the same page; within this window they share one request. Only a
 * finished page is shared: a read still in flight is never joined, since on
 * Workers a request woken by another's read can hang on its next fetch
 * (`Upstream.keepAnswers`). Failures are never reused. Only the decoded
 * heading and dates are kept, at most 32 pages, in this Worker's memory,
 * never in a store.
 */
export const PAGE_TTL: Duration.Duration = Duration.seconds(30)

export const make: Effect.Effect<
  Interface,
  never,
  HttpClient.HttpClient | MijnAfvalwijzerConfig | AddressRegister.AddressRegister
> = Effect.gen(
  function*() {
    const register = yield* AddressRegister.AddressRegister
    const client = yield* HttpClient.HttpClient
    const options = yield* MijnAfvalwijzerConfig
    const read = makeReader(client, options, yield* Retry.Retry)
    const pages = yield* Upstream.keepAnswers(read, { capacity: 32, ttl: PAGE_TTL })
    const cached: Reader = pages.get
    return MijnAfvalwijzer.of({
      forEntry: (entry) => ({
        findAddresses: findAddresses(cached, register),
        schedules: schedules(cached, entry.types)
      }),
      register
    })
  }
)

/**
 * What a consumer of `@kliko/core` sees when the site fails: whether asking
 * again may help, and a reason without page content. An outage is never
 * reported as "not found" or "no pickups".
 */
export const toUnavailable = (collector: string, error: UpstreamError): CollectorUnavailable =>
  Upstream.toUnavailable(collector, error, "unreadable page")

/**
 * The revision of this SDK's reading of the upstream: bump it when the same upstream answer would give another
 * address or schedule (a code table, a date rule, an address id format). With the registry entry it makes each
 * collector's cache version, so answers stored under the old reading are never read again.
 * `apps/mcp/test/cacheRevision.test.ts` fails until a change to this SDK's sources is recorded.
 */
export const cacheRevision = 2

/**
 * One registry entry as a `WasteCollector`: its id, name and coverage come
 * from the registry. Where the entry's calendar lists some addresses only
 * (`unlisted`), an address the site does not know is checked against the
 * register: the exact unit is `NotListed`, one the register lacks stays "not
 * found", and a register outage is an outage (`Collector.confirmUnlisted`).
 * An entry serves one municipality, so its one `unlisted` entry is the one.
 * There the register is read once per lookup, for this and for the guard on
 * the joined spelling (`A2`). Everywhere a register outage on that guard is an
 * outage, never "not found".
 */
export const toCollector = (entry: Entry, api: EntryApi, register: AddressRegister.Interface): Collector.WasteCollector => {
  const unavailable = (e: UpstreamError) => Effect.fail(toUnavailable(entry.name, e))
  const upstream = { TransportError: unavailable, UpstreamHttpError: unavailable, UpstreamDecodeError: unavailable }
  const registerDown = (down: LocatorUnavailable) =>
    Effect.fail(
      new CollectorUnavailable({
        collector: entry.name,
        transient: down.transient,
        reason: down.reason,
        detail: `address register: ${down.detail}`
      })
    )
  const confirmed = (unlisted: Municipality.Unlisted, query: Address.AddressQuery) =>
    Effect.gen(function*() {
      // One register read per lookup, shared by the spelling guard and NotListed, and only if either asks.
      const listed = yield* Effect.cached(register.addresses(query.postCode))
      const once: AddressRegister.Interface = {
        name: register.name,
        addresses: (postCode) => postCode === query.postCode ? listed : register.addresses(postCode)
      }
      const find = api.findAddresses(query, { register: once }).pipe(
        Effect.catchTags({ ...upstream, LocatorUnavailable: registerDown })
      )
      return yield* Collector.confirmUnlisted({ collector: entry.name, unlisted, register: once })(query)(find)
    })
  return {
    id: entry.id,
    cacheVersion: Collector.cacheVersion(cacheRevision, Entry, entry),
    name: entry.name,
    // No history across New Year: in January an address with no day at all is unknown, never "no pickups".
    emptyInJanuary: true,
    coverage: {
      served: entry.served,
      excluded: entry.excluded,
      ...(entry.unlisted === undefined ? {} : { unlisted: entry.unlisted }),
      ...(entry.uncarried === undefined ? {} : { uncarried: entry.uncarried })
    },
    findAddresses: (query) =>
      Option.match(Arr.head(entry.unlisted ?? []), {
        onNone: () => api.findAddresses(query).pipe(Effect.catchTags({ ...upstream, LocatorUnavailable: registerDown })),
        onSome: (unlisted) => confirmed(unlisted, query)
      }),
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
  Effect.map(Effect.service(MijnAfvalwijzer), (sdk) => Arr.map(list, (e) => toCollector(e, sdk.forEntry(e), sdk.register)))

/** Every entry in the registry, as collectors for `Calendar.layer`. */
export const collectors: Effect.Effect<Arr.NonEmptyReadonlyArray<Collector.WasteCollector>, never, MijnAfvalwijzer> =
  collectorsFor(entries)

export const layer: Layer.Layer<MijnAfvalwijzer, Config.ConfigError, HttpClient.HttpClient | AddressRegister.AddressRegister> =
  Layer.effect(MijnAfvalwijzer, make).pipe(Layer.provide(layerConfig))

export const layerWith = (
  options: Partial<Options>
): Layer.Layer<MijnAfvalwijzer, never, HttpClient.HttpClient | AddressRegister.AddressRegister> =>
  Layer.effect(MijnAfvalwijzer, make).pipe(Layer.provide(configLayer(options)))

export const layerTest = (
  site?: FakeSite,
  register: Readonly<Record<string, ReadonlyArray<AddressRegister.RegisteredAddress>>> = {}
): Layer.Layer<MijnAfvalwijzer> =>
  layerWith({}).pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, fakeHttpClient(site))),
    Layer.provide(Testing.layerRegister(register))
  )
