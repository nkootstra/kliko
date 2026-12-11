/**
 * The `TwenteMilieu` service: Ximmio's two operations with every upstream
 * failure typed, and `collector`, the same API as a `WasteCollector` for
 * `@kliko/core`'s `Calendar`.
 */
import { type Address, type Collector, CollectorUnavailable, type PickupSchedule } from "@kliko/core"
import type * as Arr from "effect/Array"
import type * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import * as Match from "effect/Match"
import { layer as configLayer, layerConfig, type Options, TwenteMilieuConfig } from "./Config.ts"
import { isTransient, type UpstreamError } from "./errors.ts"
import { fetchAddress, type FetchAddressError } from "./operations/fetchAddress.ts"
import { type CalendarQuery, getCalendar, type GetCalendarError } from "./operations/getCalendar.ts"
import { makeCaller } from "./operations/request.ts"
import * as Retry from "./Retry.ts"
import { type FakeData, fakeHttpClient } from "./Testing.ts"

/** The collector's stable id: part of every cache key, so never change it. */
export const COLLECTOR_ID = "twentemilieu"
export const COLLECTOR_NAME = "Twente Milieu"

export interface Interface {
  /** Raw `FetchAdress`: every matching address (building plus units). */
  readonly fetchAddress: (
    query: Address.AddressQuery
  ) => Effect.Effect<Arr.NonEmptyReadonlyArray<Address.Address>, FetchAddressError>
  /** Raw `GetCalendar`: schedules grouped by type. */
  readonly getCalendar: (query: CalendarQuery) => Effect.Effect<ReadonlyArray<PickupSchedule>, GetCalendarError>
}

export class TwenteMilieu extends Context.Service<TwenteMilieu, Interface>()("@kliko/twentemilieu/TwenteMilieu") {
  /** Live: needs an `HttpClient`; options from `Config` (`TWENTEMILIEU_*`) with defaults. */
  static get layer(): Layer.Layer<TwenteMilieu, Config.ConfigError, HttpClient.HttpClient> {
    return layer
  }
  /** Live with fixed options merged over the defaults. */
  static layerWith(options: Partial<Options>): Layer.Layer<TwenteMilieu, never, HttpClient.HttpClient> {
    return layerWith(options)
  }
  /** The real SDK over an in-memory Ximmio (see `Testing.ts`). */
  static layerTest(data?: FakeData): Layer.Layer<TwenteMilieu> {
    return layerTest(data)
  }
}

export const make: Effect.Effect<Interface, never, HttpClient.HttpClient | TwenteMilieuConfig> = Effect.gen(function*() {
  const client = yield* HttpClient.HttpClient
  const options = yield* TwenteMilieuConfig
  const caller = makeCaller(client, options, yield* Retry.Retry)
  return TwenteMilieu.of({
    fetchAddress: fetchAddress(caller, options),
    getCalendar: getCalendar(caller, options)
  })
})

/**
 * What a consumer of `@kliko/core` sees when Ximmio fails: whether asking
 * again may help, and a reason without the payload (which can echo an address).
 */
export const toUnavailable = (error: UpstreamError): CollectorUnavailable =>
  new CollectorUnavailable({
    collector: COLLECTOR_NAME,
    transient: isTransient(error),
    detail: Match.valueTags(error, {
      TransportError: (e) => `${e.operation}: ${e.reason}`,
      UpstreamHttpError: (e) => `${e.operation}: HTTP ${e.status}`,
      UpstreamRejected: (e) => `${e.operation}: rejected (code ${e.messageCode}, ${e.meaning})`,
      UpstreamDecodeError: (e) => `${e.operation}: unreadable response`
    })
  })

const unavailable = {
  TransportError: (e: UpstreamError) => Effect.fail(toUnavailable(e)),
  UpstreamHttpError: (e: UpstreamError) => Effect.fail(toUnavailable(e)),
  UpstreamRejected: (e: UpstreamError) => Effect.fail(toUnavailable(e)),
  UpstreamDecodeError: (e: UpstreamError) => Effect.fail(toUnavailable(e))
}

/** Twente Milieu as a `WasteCollector` for `@kliko/core`'s `Calendar`. */
export const collector: Effect.Effect<Collector.WasteCollector, never, TwenteMilieu> = Effect.gen(function*() {
  const sdk = yield* TwenteMilieu
  return {
    id: COLLECTOR_ID,
    name: COLLECTOR_NAME,
    findAddresses: (query) => sdk.fetchAddress(query).pipe(Effect.catchTags(unavailable)),
    schedules: (query) =>
      sdk.getCalendar(query).pipe(
        Effect.catchTags({
          ...unavailable,
          // The Calendar checks the range before asking, so this would be a bug.
          InvalidParameters: (e) => Effect.die(e)
        })
      )
  }
})

export const layer: Layer.Layer<TwenteMilieu, Config.ConfigError, HttpClient.HttpClient> = Layer.effect(TwenteMilieu, make)
  .pipe(Layer.provide(layerConfig))

export const layerWith = (options: Partial<Options>): Layer.Layer<TwenteMilieu, never, HttpClient.HttpClient> =>
  Layer.effect(TwenteMilieu, make).pipe(Layer.provide(configLayer(options)))

export const layerTest = (data?: FakeData): Layer.Layer<TwenteMilieu> =>
  layerWith({}).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, fakeHttpClient(data))))
