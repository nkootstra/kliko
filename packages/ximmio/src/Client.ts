/**
 * The `Ximmio` service: Ximmio's two operations for any tenant, with every
 * upstream failure typed; and `collectors`, one `WasteCollector` per tenant in
 * the registry, for `@kliko/core`'s `Calendar`.
 */
import { type Address, Collector, CollectorUnavailable, type PickupSchedule, PickupType, Upstream } from "@kliko/core"
import * as Arr from "effect/Array"
import type * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { layer as configLayer, layerConfig, type Options, XimmioConfig } from "./Config.ts"
import { isTransient, type UpstreamError } from "./errors.ts"
import { fetchAddress, type FetchAddressError } from "./operations/fetchAddress.ts"
import { type CalendarQuery, getCalendar, type GetCalendarError } from "./operations/getCalendar.ts"
import { makeCaller } from "./operations/request.ts"
import * as Retry from "./Retry.ts"
import { Tenant, tenants } from "./Tenant.ts"
import { type FakeData, fakeHttpClient } from "./Testing.ts"

/** Where a call goes: a company code on a host. */
export type Target = Pick<Tenant, "host" | "companyCode">

/** Ximmio's operations for one tenant. */
export interface TenantApi {
  /** Raw `FetchAdress`: every matching address (building plus units). */
  readonly fetchAddress: (
    query: Address.AddressQuery
  ) => Effect.Effect<Arr.NonEmptyReadonlyArray<Address.Address>, FetchAddressError>
  /** Raw `GetCalendar`: schedules grouped by type. */
  readonly getCalendar: (query: CalendarQuery) => Effect.Effect<ReadonlyArray<PickupSchedule>, GetCalendarError>
}

export interface Interface {
  readonly forTenant: (target: Target) => TenantApi
}

export class Ximmio extends Context.Service<Ximmio, Interface>()("@kliko/ximmio/Ximmio") {
  /** Live: needs an `HttpClient`; options from `Config` (`XIMMIO_*`) with defaults. */
  static get layer(): Layer.Layer<Ximmio, Config.ConfigError, HttpClient.HttpClient> {
    return layer
  }
  /** Live with fixed options merged over the defaults. */
  static layerWith(options: Partial<Options>): Layer.Layer<Ximmio, never, HttpClient.HttpClient> {
    return layerWith(options)
  }
  /** The real SDK over an in-memory Ximmio with these tenants' data (see `Testing.ts`). */
  static layerTest(...data: ReadonlyArray<FakeData>): Layer.Layer<Ximmio> {
    return layerTest(...data)
  }
}

export const make: Effect.Effect<Interface, never, HttpClient.HttpClient | XimmioConfig> = Effect.gen(function*() {
  const client = yield* HttpClient.HttpClient
  const options = yield* XimmioConfig
  const caller = makeCaller(client, options, yield* Retry.Retry)
  return Ximmio.of({
    forTenant: (target) => ({
      fetchAddress: fetchAddress(caller, target),
      getCalendar: getCalendar(caller, target)
    })
  })
})

/**
 * What a consumer of `@kliko/core` sees when Ximmio fails: whether asking
 * again may help, and a reason without the payload (which can echo an address).
 */
export const toUnavailable = (collector: string, error: UpstreamError): CollectorUnavailable =>
  Match.valueTags(error, {
    TransportError: (e) => Upstream.toUnavailable(collector, e),
    UpstreamHttpError: (e) => Upstream.toUnavailable(collector, e),
    UpstreamDecodeError: (e) => Upstream.toUnavailable(collector, e),
    UpstreamRejected: (e) =>
      new CollectorUnavailable({
        collector,
        transient: isTransient(e),
        // A 164 is Ximmio's outage (`isTransient`), so the cache may stand in with its stale answer; any other
        // rejection is an answer. The reason agrees with `transient`, as `transientOf` documents.
        reason: isTransient(e) ? "upstreamError" : "refused",
        detail: `${e.operation}: rejected (code ${e.messageCode}, ${e.meaning})`
      })
  })

const isKnownKey = Schema.is(PickupType.KnownPickupTypeKey)

/** The tenant's own put-out rule for a schedule's type, when its registry entry has one. */
const withPutOut = (tenant: Tenant) => (schedule: PickupSchedule): PickupSchedule =>
  Option.liftPredicate(PickupType.key(schedule.type), isKnownKey).pipe(
    Option.flatMap((key) => Option.fromNullishOr(tenant.putOut?.[key])),
    Option.match({
      onNone: () => schedule,
      onSome: (putOut) => ({ ...schedule, putOut })
    })
  )

/**
 * How long Kliko believes a Ximmio calendar with no pickup at all (the owner's decision, 18 December 2026).
 * Ximmio answers "no kerbside collection" (flats on shared containers) and, during an outage, homes that do
 * have bins with the same success-shaped empty list: on 18 December 2026, for about four minutes (11:51 to
 * 11:55), every Meerlanden home sampled came back empty. Five minutes is of the order of that window, so a
 * wrong "no pickups" outlives an outage by at most five minutes, while a flat's real empty answer costs one
 * request per address per five minutes asked. An empty answer is never served stale either (`ResponseCache`).
 */
export const EMPTY_SCHEDULE_FRESH = Duration.minutes(5)

/**
 * The revision of this SDK's reading of the upstream: bump it when the same upstream answer would give another
 * address or schedule (a code table, a date rule, an address id format). With the registry entry it makes each
 * collector's cache version, so answers stored under the old reading are never read again.
 * `apps/mcp/test/cacheRevision.test.ts` fails until a change to this SDK's sources is recorded.
 */
export const cacheRevision = 1

/** One tenant as a `WasteCollector`: its id, name, coverage, credit and put-out rules come from the registry. */
export const toCollector = (tenant: Tenant, api: TenantApi): Collector.WasteCollector => {
  const unavailable = (e: UpstreamError) => Effect.fail(toUnavailable(tenant.name, e))
  const upstream = {
    TransportError: unavailable,
    UpstreamHttpError: unavailable,
    UpstreamRejected: unavailable,
    UpstreamDecodeError: unavailable
  }
  return {
    id: tenant.id,
    cacheVersion: Collector.cacheVersion(cacheRevision, Tenant, tenant),
    name: tenant.name,
    coverage: { served: tenant.served, excluded: tenant.excluded },
    ...(tenant.attribution === undefined ? {} : { attribution: tenant.attribution }),
    emptyScheduleFresh: EMPTY_SCHEDULE_FRESH,
    findAddresses: (query) => api.fetchAddress(query).pipe(Effect.catchTags(upstream)),
    schedules: (query) =>
      api.getCalendar(query).pipe(
        Effect.map(Arr.map(withPutOut(tenant))),
        Effect.catchTags({
          ...upstream,
          // The Calendar checks the range before asking, so this would be a bug.
          InvalidParameters: (e) => Effect.die(e)
        })
      )
  }
}

/** The given tenants as collectors. */
export const collectorsFor = (
  list: Arr.NonEmptyReadonlyArray<Tenant>
): Effect.Effect<Arr.NonEmptyReadonlyArray<Collector.WasteCollector>, never, Ximmio> =>
  Effect.map(Effect.service(Ximmio), (sdk) => Arr.map(list, (tenant) => toCollector(tenant, sdk.forTenant(tenant))))

/** Every tenant in the registry, as collectors for `Calendar.layer`. */
export const collectors: Effect.Effect<Arr.NonEmptyReadonlyArray<Collector.WasteCollector>, never, Ximmio> =
  collectorsFor(tenants)

export const layer: Layer.Layer<Ximmio, Config.ConfigError, HttpClient.HttpClient> = Layer.effect(Ximmio, make).pipe(
  Layer.provide(layerConfig)
)

export const layerWith = (options: Partial<Options>): Layer.Layer<Ximmio, never, HttpClient.HttpClient> =>
  Layer.effect(Ximmio, make).pipe(Layer.provide(configLayer(options)))

export const layerTest = (...data: ReadonlyArray<FakeData>): Layer.Layer<Ximmio> =>
  layerWith({}).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, fakeHttpClient(...data))))
