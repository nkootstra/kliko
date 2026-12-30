/**
 * The `Omrin` service: the calendar form's operations, with every upstream
 * failure typed; and `collectors`, the one Omrin `WasteCollector` for
 * `@kliko/core`'s `Calendar`.
 */
import { type Address, Collector, type CollectorUnavailable, type PickupSchedule, Upstream } from "@kliko/core"
import * as Arr from "effect/Array"
import type * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import { layer as configLayer, layerConfig, OmrinConfig, type Options } from "./Config.ts"
import { TransportError, type UpstreamError } from "./errors.ts"
import { findAddresses, type FindAddressesError } from "./operations/findAddresses.ts"
import { makePages } from "./operations/pages.ts"
import { schedules, type SchedulesError } from "./operations/schedules.ts"
import { makeSessions } from "./operations/session.ts"
import { Registry, registry } from "./Registry.ts"
import * as Retry from "./Retry.ts"
import { type FakeOmrin, fakeHttpClient } from "./Testing.ts"

export interface Interface {
  /** The address the query names, exactly as typed, if Omrin knows it. */
  readonly findAddresses: (query: Address.AddressQuery) => Effect.Effect<Address.Address, FindAddressesError>
  /** The address's pickups in a date range, as far as Omrin has published them. */
  readonly schedules: (query: Collector.ScheduleQuery) => Effect.Effect<ReadonlyArray<PickupSchedule>, SchedulesError>
}

export class Omrin extends Context.Service<Omrin, Interface>()("@kliko/omrin/Omrin") {
  /** Live: needs an `HttpClient`; options from `Config` (`OMRIN_*`) with defaults. */
  static get layer(): Layer.Layer<Omrin, Config.ConfigError, HttpClient.HttpClient> {
    return layer
  }
  /** Live with fixed options merged over the defaults. */
  static layerWith(options: Partial<Options>): Layer.Layer<Omrin, never, HttpClient.HttpClient> {
    return layerWith(options)
  }
  /** The real SDK over an in-memory Omrin with these addresses (see `Testing.ts`). */
  static layerTest(omrin?: FakeOmrin): Layer.Layer<Omrin> {
    return layerTest(omrin)
  }
}

/**
 * The longest a whole operation may take, every request and retry included:
 * finding an address (the lookup and one form session, or two when Omrin's
 * unknown-address page is confirmed, up to 8 requests) or reading a calendar
 * (the lookup and one form session, 4 requests; none within 30 seconds of the
 * find that read the same page). Each request has its own
 * timeout (`OMRIN_REQUEST_TIMEOUT`, 10 s) and one retry after a hang, so a
 * chain of them could run far past the 30 s a waiter on a shared load waits
 * (`InFlight`); past this deadline the operation is a transient outage, never
 * "not found" or "no pickups".
 */
export const OPERATION_DEADLINE: Duration.Duration = Duration.seconds(25)

/** Fails `operation` as a transient outage when it runs past {@link OPERATION_DEADLINE}. */
const withinDeadline = (operation: string) => <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<A, E | TransportError> =>
  Effect.timeoutOrElse(effect, {
    duration: OPERATION_DEADLINE,
    orElse: () =>
      Effect.fail(new TransportError({ operation, reason: "timeout", detail: `the whole ${operation} ran past ${Duration.format(OPERATION_DEADLINE)}` }))
  })

export const make: Effect.Effect<Interface, never, HttpClient.HttpClient | OmrinConfig> = Effect.gen(function*() {
  const sessions = makeSessions(yield* HttpClient.HttpClient, yield* OmrinConfig, yield* Retry.Retry)
  const pages = yield* makePages(sessions)
  const find = findAddresses(sessions, pages.keep)
  const read = schedules(pages, registry.leftOut)
  return Omrin.of({
    findAddresses: (query) => withinDeadline("find")(find(query)),
    schedules: (query) => withinDeadline("schedules")(read(query))
  })
})

/**
 * What a consumer of `@kliko/core` sees when Omrin fails: whether asking again
 * may help, and a reason without response content. An outage is never
 * reported as "not found" or "no pickups".
 */
export const toUnavailable = (collector: string, error: UpstreamError): CollectorUnavailable =>
  Upstream.toUnavailable(collector, error)

/**
 * The revision of this SDK's reading of the upstream: bump it when the same upstream answer would give another
 * address or schedule (a code table, a date rule, an address id format). With the registry entry it makes each
 * collector's cache version, so answers stored under the old reading are never read again.
 * `apps/mcp/test/cacheRevision.test.ts` fails until a change to this SDK's sources is recorded.
 */
export const cacheRevision = 2

/**
 * The registry as a `WasteCollector`: its id, name and coverage come from the
 * registry. Omrin's form names no municipality, so the `Calendar` (through
 * PDOK) asks it only about addresses in a municipality it serves.
 */
export const toCollector = (entry: Registry, api: Interface): Collector.WasteCollector => {
  const unavailable = (e: UpstreamError) => Effect.fail(toUnavailable(entry.name, e))
  const upstream = { TransportError: unavailable, UpstreamHttpError: unavailable, UpstreamDecodeError: unavailable }
  return {
    id: entry.id,
    cacheVersion: Collector.cacheVersion(cacheRevision, Registry, entry),
    name: entry.name,
    attribution: entry.attribution,
    coverage: { served: entry.served, excluded: entry.excluded },
    findAddresses: (query) =>
      api.findAddresses(query).pipe(
        Effect.catchTags(upstream),
        Effect.map(Arr.of)
      ),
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

/** Omrin as collectors for `Calendar.layer`: one, for every served municipality. */
export const collectors: Effect.Effect<Arr.NonEmptyReadonlyArray<Collector.WasteCollector>, never, Omrin> = Effect.map(
  Effect.service(Omrin),
  (sdk) => Arr.of(toCollector(registry, sdk))
)

export const layer: Layer.Layer<Omrin, Config.ConfigError, HttpClient.HttpClient> = Layer.effect(Omrin, make).pipe(
  Layer.provide(layerConfig)
)

export const layerWith = (options: Partial<Options>): Layer.Layer<Omrin, never, HttpClient.HttpClient> =>
  Layer.effect(Omrin, make).pipe(Layer.provide(configLayer(options)))

export const layerTest = (omrin?: FakeOmrin): Layer.Layer<Omrin> =>
  layerWith({}).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, fakeHttpClient(omrin))))
