/**
 * The `MijnAfvalhulp` service: Afvalhulp's site operations, with every
 * upstream failure typed; and `collectors`, one `WasteCollector` per registry
 * entry for `@kliko/core`'s `Calendar`.
 */
import { type Address, AddressRegister, Collector, type AddressNotFound, type CollectorUnavailable, type PickupSchedule, PickupType, PlainDate, Upstream } from "@kliko/core"
import * as Arr from "effect/Array"
import type * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import { layer as configLayer, layerConfig, MijnAfvalhulpConfig, type Options } from "./Config.ts"
import { type UpstreamError, UpstreamDecodeError } from "./errors.ts"
import { makeAnswers } from "./operations/answers.ts"
import { findAddresses, type FindAddressesError, type Found } from "./operations/findAddresses.ts"
import { type Entry, type Listed, schedules, type SchedulesError } from "./operations/schedules.ts"
import { makeSessions } from "./operations/session.ts"
import { Entry as RegistryEntry, entries } from "./Registry.ts"
import * as Retry from "./Retry.ts"
import * as AfvalhulpPickupType from "./schemas/PickupType.ts"
import { type FakeAfvalhulp, type FakeHome, fakeHttpClient, fakeRegister } from "./Testing.ts"

export interface Interface {
  /** The address the query names, exactly as typed, if Afvalhulp knows it, with the municipality it puts it in. */
  readonly findAddresses: (query: Address.AddressQuery) => Effect.Effect<Found, FindAddressesError>
  /** The address's collections in a date range, as far as Afvalhulp has published them. */
  readonly schedules: (query: Collector.ScheduleQuery) => Effect.Effect<Listed, SchedulesError>
  /**
   * The national address register, asked only when Afvalhulp does not list an
   * address, to tell a real address it leaves out (`NotListed`) from one that
   * does not exist (see `toCollector`).
   */
  readonly register: AddressRegister.Interface
}

export class MijnAfvalhulp extends Context.Service<MijnAfvalhulp, Interface>()("@kliko/mijnafvalhulp/MijnAfvalhulp") {
  /** Live: needs an `HttpClient` and the `AddressRegister`; options from `Config` (`MIJNAFVALHULP_*`) with defaults. */
  static get layer(): Layer.Layer<MijnAfvalhulp, Config.ConfigError, HttpClient.HttpClient | AddressRegister.AddressRegister> {
    return layer
  }
  /** Live with fixed options merged over the defaults. */
  static layerWith(
    options: Partial<Options>
  ): Layer.Layer<MijnAfvalhulp, never, HttpClient.HttpClient | AddressRegister.AddressRegister> {
    return layerWith(options)
  }
  /**
   * The real SDK over an in-memory Afvalhulp with these homes, and a register
   * that lists them and `registerOnly`, real addresses Afvalhulp leaves out
   * (see `Testing.ts`).
   */
  static layerTest(fake?: FakeAfvalhulp, registerOnly?: ReadonlyArray<FakeHome>): Layer.Layer<MijnAfvalhulp> {
    return layerTest(fake, registerOnly)
  }
}

export const make: Effect.Effect<
  Interface,
  never,
  HttpClient.HttpClient | MijnAfvalhulpConfig | AddressRegister.AddressRegister
> = Effect.gen(function*() {
  const sessions = makeSessions(yield* HttpClient.HttpClient, yield* MijnAfvalhulpConfig, yield* Retry.Retry)
  // The lookup keeps the calendar it read for 30 seconds; the calendar read that follows reads it (`answers.ts`).
  const answers = yield* makeAnswers(sessions)
  return MijnAfvalhulp.of({
    findAddresses: findAddresses(sessions, answers.keep),
    schedules: schedules(answers),
    register: yield* AddressRegister.AddressRegister
  })
})

/**
 * What a consumer of `@kliko/core` sees when Afvalhulp fails: whether asking
 * again may help, and a reason without response content. An outage is never
 * reported as "not found" or "no pickups".
 */
export const toUnavailable = (collector: string, error: UpstreamError): CollectorUnavailable =>
  Upstream.toUnavailable(collector, error)

/**
 * Afvalhulp's collections as a collector's schedules: each product mapped to
 * its type under the entry's own table, grouped by type with every day once
 * in date order, the collector's put-out rule attached where it has one.
 * Pure, so the rules are tested without HTTP.
 */
export const toSchedules = (entry: RegistryEntry, list: ReadonlyArray<Entry>): ReadonlyArray<PickupSchedule> => {
  const typed = Arr.map(list, (e) => ({ type: AfvalhulpPickupType.fromProduct(entry.products, e.product), product: e.product, date: e.date }))
  const byType = Arr.groupBy(typed, (pickup) => PickupType.key(pickup.type))
  return Arr.sort(
    Arr.map(Record.values(byType), (group): PickupSchedule => {
      const first = Arr.headNonEmpty(group)
      const dates = Arr.dedupe(Arr.sort(Arr.map(group, (pickup) => pickup.date), PlainDate.Order))
      return Option.match(Record.get(entry.putOut, first.product), {
        onNone: () => ({ type: first.type, dates }),
        onSome: (putOut) => ({ type: first.type, dates, putOut })
      })
    }),
    AfvalhulpPickupType.ScheduleOrder
  )
}

/**
 * The revision of this SDK's reading of the upstream: bump it when the same upstream answer would give another
 * address or schedule (a code table, a date rule, an address id format). With the registry entry it makes each
 * collector's cache version, so answers stored under the old reading are never read again.
 * `apps/mcp/test/cacheRevision.test.ts` fails until a change to this SDK's sources is recorded.
 */
export const cacheRevision = 1

/**
 * A registry entry as a `WasteCollector`: it accepts an address only if
 * Afvalhulp puts it in the entry's municipality (the page title). A postcode
 * Afvalhulp does not serve, or another municipality, is not this collector's
 * address. Afvalhulp's address list is not the national one: where the entry
 * names its municipality in `unlisted`, every miss (unknown, postcode not
 * served, another municipality) is checked against the national register, and
 * the exact unit the register places there is `NotListed`, never "not found".
 * Afvalhulp also once refused every address for an evening (see
 * `VERIFICATION.md`); `NotListed` is never cached, so such an evening ends
 * with Afvalhulp's.
 */
export const toCollector = (entry: RegistryEntry, api: Interface): Collector.WasteCollector => {
  const unavailable = (e: UpstreamError) => Effect.fail(toUnavailable(entry.name, e))
  const upstream = { TransportError: unavailable, UpstreamHttpError: unavailable, UpstreamDecodeError: unavailable }
  const unlisted = (query: Address.AddressQuery) =>
  <A>(find: Effect.Effect<A, AddressNotFound | CollectorUnavailable>) =>
    Arr.match(entry.unlisted, {
      onEmpty: () => find,
      onNonEmpty: ([first]) => Collector.confirmUnlisted({ collector: entry.name, unlisted: first, register: api.register })(query)(find)
    })
  return {
    id: entry.id,
    cacheVersion: Collector.cacheVersion(cacheRevision, RegistryEntry, entry),
    name: entry.name,
    coverage: { served: entry.served, excluded: entry.excluded, unlisted: entry.unlisted },
    attribution: entry.attribution,
    findAddresses: (query) =>
      unlisted(query)(api.findAddresses(query).pipe(
        Effect.catchTags({
          ...upstream,
          PostcodeNotServed: () =>
            Effect.logDebug("afvalhulp does not serve this postcode").pipe(
              Effect.andThen(Effect.fail(Collector.notFoundFor(query)))
            )
        }),
        Effect.flatMap((found) =>
          found.tenant === entry.tenant
            ? Effect.succeed(Arr.of(found.address))
            : Effect.logDebug("afvalhulp address in another municipality").pipe(
              Effect.annotateLogs({ collector: entry.id }),
              Effect.andThen(Effect.fail(Collector.notFoundFor(query)))
            )
        )
      )),
    schedules: (query) =>
      api.schedules(query).pipe(
        Effect.flatMap((listed) =>
          listed.tenant === entry.tenant
            ? Effect.succeed(toSchedules(entry, listed.entries))
            : unavailable(new UpstreamDecodeError({ operation: "calendar", issue: "the page names another municipality", reason: "outOfArea" }))
        ),
        Effect.tap((schedules) => {
          const unknown = Arr.filter(schedules, (s) => PickupType.PickupType.guards.Unknown(s.type))
          return Arr.isReadonlyArrayNonEmpty(unknown)
            ? Effect.logDebug("afvalhulp products without a rule").pipe(
              Effect.annotateLogs({ collector: entry.id, products: Arr.map(unknown, (s) => PickupType.key(s.type)).join(", ") })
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

/** Afvalhulp as collectors for `Calendar.layer`: one per registry entry. */
export const collectors: Effect.Effect<Arr.NonEmptyReadonlyArray<Collector.WasteCollector>, never, MijnAfvalhulp> = Effect.map(
  Effect.service(MijnAfvalhulp),
  (sdk) => Arr.map(entries, (entry) => toCollector(entry, sdk))
)

export const layer: Layer.Layer<MijnAfvalhulp, Config.ConfigError, HttpClient.HttpClient | AddressRegister.AddressRegister> =
  Layer.effect(MijnAfvalhulp, make).pipe(Layer.provide(layerConfig))

export const layerWith = (
  options: Partial<Options>
): Layer.Layer<MijnAfvalhulp, never, HttpClient.HttpClient | AddressRegister.AddressRegister> =>
  Layer.effect(MijnAfvalhulp, make).pipe(Layer.provide(configLayer(options)))

export const layerTest = (fake?: FakeAfvalhulp, registerOnly?: ReadonlyArray<FakeHome>): Layer.Layer<MijnAfvalhulp> =>
  layerWith({}).pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, fakeHttpClient(fake))),
    Layer.provide(fakeRegister(fake, registerOnly))
  )
