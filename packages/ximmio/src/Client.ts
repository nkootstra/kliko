/**
 * The `Ximmio` service: Ximmio's two operations for any tenant, with every
 * upstream failure typed; and `collectors`, one `WasteCollector` per tenant in
 * the registry, for `@kliko/core`'s `Calendar`.
 */
import { type Address, AddressRegister, Collector, CollectorUnavailable, type LocatorUnavailable, type PickupSchedule, PickupType, Testing, Upstream } from "@kliko/core"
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
import { isTransient, UpstreamDecodeError, type UpstreamError } from "./errors.ts"
import { fetchAddress, type FetchAddressError } from "./operations/fetchAddress.ts"
import { type CalendarQuery, getCalendar, type GetCalendarError } from "./operations/getCalendar.ts"
import { leftOutOf, rulesFor, widened, within } from "./operations/leftOut.ts"
import { makeCaller } from "./operations/request.ts"
import * as Retry from "./Retry.ts"
import { Tenant, tenants } from "./Tenant.ts"
import { type FakeData, fakeHttpClient } from "./Testing.ts"

/** Where a call goes: a company code on a host. */
export type Target = Pick<Tenant, "host" | "companyCode" | "refusesUnknown">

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
  /**
   * The national address register, asked by postcode only, for the guard on a
   * unit whose letter and addition Ximmio splits otherwise (see `toCollector`).
   */
  readonly register: AddressRegister.Interface
}

export class Ximmio extends Context.Service<Ximmio, Interface>()("@kliko/ximmio/Ximmio") {
  /** Live: needs an `HttpClient` and the `AddressRegister`; options from `Config` (`XIMMIO_*`) with defaults. */
  static get layer(): Layer.Layer<Ximmio, Config.ConfigError, HttpClient.HttpClient | AddressRegister.AddressRegister> {
    return layer
  }
  /** Live with fixed options merged over the defaults. */
  static layerWith(options: Partial<Options>): Layer.Layer<Ximmio, never, HttpClient.HttpClient | AddressRegister.AddressRegister> {
    return layerWith(options)
  }
  /** The real SDK over an in-memory Ximmio with these tenants' data (see `Testing.ts`) and an empty address register. */
  static layerTest(...data: ReadonlyArray<FakeData>): Layer.Layer<Ximmio> {
    return layerTest(...data)
  }
  /** As {@link layerTest}, over an in-memory address register with these postcodes. */
  static layerTestWith(
    register: Readonly<Record<string, ReadonlyArray<AddressRegister.RegisteredAddress>>>,
    ...data: ReadonlyArray<FakeData>
  ): Layer.Layer<Ximmio> {
    return layerTestWith(register, ...data)
  }
}

export const make: Effect.Effect<Interface, never, HttpClient.HttpClient | XimmioConfig | AddressRegister.AddressRegister> = Effect.gen(function*() {
  const client = yield* HttpClient.HttpClient
  const options = yield* XimmioConfig
  const register = yield* AddressRegister.AddressRegister
  const caller = makeCaller(client, options, yield* Retry.Retry)
  return Ximmio.of({
    forTenant: (target) => ({
      fetchAddress: fetchAddress(caller, target),
      getCalendar: getCalendar(caller, target)
    }),
    register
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
export const cacheRevision = 3

/** A letter and an addition joined, letters and digits only, upper case: `A`, `1` and `A1` all read `A1`. */
const joined = (letter: string | null | undefined, addition: string | null | undefined): string =>
  `${letter ?? ""}${addition ?? ""}`.replace(/[^0-9A-Za-z]/g, "").toUpperCase()

/**
 * The unit a query names when Ximmio writes its letter and addition in other
 * fields than the register: a letter in the addition field (`A` as addition,
 * no letter), or an addition split into a letter and digits (`A1` as letter
 * `A`, addition `1`). Taken only when exactly one row at the number reads the
 * same joined, and only when the register lists no other unit at that number
 * that reads the same joined under another split (letter `A` and addition `A`
 * are two homes, and Ximmio's row could be the other one). Nothing taken is
 * none; a register outage is an outage, never a guess. The row is returned
 * under the query's own letter and addition, so the `Calendar` selects it.
 */
const splitOtherwise = (
  tenant: Tenant,
  api: TenantApi,
  register: AddressRegister.Interface,
  query: Address.AddressQuery,
  rows: ReadonlyArray<Address.Address>
): Effect.Effect<Option.Option<Address.Address>, FetchAddressError | CollectorUnavailable> =>
  Effect.gen(function*() {
    const wanted = joined(query.houseLetter, query.addition)
    // Asked with a letter, Ximmio lists only the rows with that letter (all of them at ACV): the units at the number are asked again without it.
    const all = query.houseLetter === undefined
      ? rows
      : yield* api.fetchAddress({ postCode: query.postCode, houseNumber: query.houseNumber }).pipe(
        Effect.catchTag("AddressNotFound", () => Effect.succeed<ReadonlyArray<Address.Address>>([]))
      )
    const same = Arr.filter(all, (row) => joined(row.houseLetter, row.addition) === wanted)
    const [only, ...more] = same
    if (only === undefined || more.length > 0) return Option.none()
    const listed = yield* register.addresses(query.postCode).pipe(
      Effect.mapError((down: LocatorUnavailable) =>
        new CollectorUnavailable({
          collector: tenant.name,
          transient: down.transient,
          reason: down.reason,
          detail: `address register: ${down.detail}`
        })
      )
    )
    const otherSplit = Arr.some(listed, (a) =>
      a.houseNumber === query.houseNumber &&
      joined(a.houseLetter, a.addition) === wanted &&
      !(a.houseLetter === (query.houseLetter ?? "") && a.addition === (query.addition ?? "")))
    return otherSplit
      ? Option.none()
      : Option.some({ ...only, houseLetter: query.houseLetter ?? null, addition: query.addition ?? null })
  })

/**
 * Ximmio's rows, refused when two different address ids carry exactly the letter and addition asked for (none asked:
 * the bare number). They may have different calendars and nothing says which is the home's, so the answer is
 * unreadable, never the first row's days. The same id listed twice is one address.
 */
const oneRowPerAddress = (
  query: Address.AddressQuery,
  rows: Arr.NonEmptyReadonlyArray<Address.Address>
): Effect.Effect<Arr.NonEmptyReadonlyArray<Address.Address>, UpstreamDecodeError> => {
  const exact = Arr.filter(rows, (row) => row.houseLetter === (query.houseLetter ?? null) && row.addition === (query.addition ?? null))
  return Arr.dedupe(Arr.map(exact, (row) => String(row.id))).length > 1
    ? Effect.fail(new UpstreamDecodeError({ operation: "fetchAddress", issue: "two address ids for exactly the address asked" }))
    : Effect.succeed(rows)
}

/**
 * One tenant as a `WasteCollector`: its id, name, coverage, credit and put-out rules come from the registry.
 * An address is Ximmio's rows as they are, unless they hold no unit the query names (`Collector.selectAddress`)
 * and the query has a letter or addition: then the unit Ximmio splits otherwise, if any (`splitOtherwise`).
 * Schedules are Ximmio's as they are, plus the types the registry's `leftOut` says this home's year leaves out
 * (see `operations/leftOut.ts`), asked over that whole year.
 */
export const toCollector = (tenant: Tenant, api: TenantApi, register: AddressRegister.Interface): Collector.WasteCollector => {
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
    coverage: {
      served: tenant.served,
      excluded: tenant.excluded,
      ...(tenant.starts === undefined ? {} : { starts: tenant.starts })
    },
    ...(tenant.attribution === undefined ? {} : { attribution: tenant.attribution }),
    emptyScheduleFresh: EMPTY_SCHEDULE_FRESH,
    findAddresses: (query) => {
      const strict = Effect.flatMap(api.fetchAddress(query), (rows) => oneRowPerAddress(query, rows))
      if (query.houseLetter === undefined && query.addition === undefined) return strict.pipe(Effect.catchTags(upstream))
      return Effect.gen(function*() {
        const rows = yield* strict.pipe(
          Effect.catchTag("AddressNotFound", () => Effect.succeed<ReadonlyArray<Address.Address>>([]))
        )
        const selected = Arr.isReadonlyArrayNonEmpty(rows)
          ? yield* Effect.option(Collector.selectAddress(query, rows))
          : Option.none()
        if (Option.isSome(selected) && Arr.isReadonlyArrayNonEmpty(rows)) return rows
        const other = yield* splitOtherwise(tenant, api, register, query, rows)
        if (Option.isSome(other)) return Arr.of(other.value)
        if (Arr.isReadonlyArrayNonEmpty(rows)) return rows
        return yield* Collector.notFoundFor(query)
      }).pipe(Effect.catchTags(upstream))
    },
    schedules: (query) => {
      const rules = rulesFor(tenant, query)
      const asked = rules.length === 0 ? query : { ...query, ...widened(query, rules) }
      return api.getCalendar(asked).pipe(
        Effect.map((schedules) => rules.length === 0 ? schedules : [...within(schedules, query), ...leftOutOf(schedules, rules)]),
        Effect.map(Arr.map(withPutOut(tenant))),
        Effect.catchTags({
          ...upstream,
          // The Calendar checks the range before asking, so this would be a bug.
          InvalidParameters: (e) => Effect.die(e)
        })
      )
    }
  }
}

/** The given tenants as collectors. */
export const collectorsFor = (
  list: Arr.NonEmptyReadonlyArray<Tenant>
): Effect.Effect<Arr.NonEmptyReadonlyArray<Collector.WasteCollector>, never, Ximmio> =>
  Effect.map(Effect.service(Ximmio), (sdk) => Arr.map(list, (tenant) => toCollector(tenant, sdk.forTenant(tenant), sdk.register)))

/** Every tenant in the registry, as collectors for `Calendar.layer`. */
export const collectors: Effect.Effect<Arr.NonEmptyReadonlyArray<Collector.WasteCollector>, never, Ximmio> =
  collectorsFor(tenants)

export const layer: Layer.Layer<Ximmio, Config.ConfigError, HttpClient.HttpClient | AddressRegister.AddressRegister> = Layer.effect(Ximmio, make).pipe(
  Layer.provide(layerConfig)
)

export const layerWith = (options: Partial<Options>): Layer.Layer<Ximmio, never, HttpClient.HttpClient | AddressRegister.AddressRegister> =>
  Layer.effect(Ximmio, make).pipe(Layer.provide(configLayer(options)))

export const layerTestWith = (
  register: Readonly<Record<string, ReadonlyArray<AddressRegister.RegisteredAddress>>>,
  ...data: ReadonlyArray<FakeData>
): Layer.Layer<Ximmio> =>
  layerWith({}).pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, fakeHttpClient(...data))),
    Layer.provide(Testing.layerRegister(register))
  )

export const layerTest = (...data: ReadonlyArray<FakeData>): Layer.Layer<Ximmio> => layerTestWith({}, ...data)
