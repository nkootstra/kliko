/**
 * The `KlikoGroep` service: per portal, the address lookup (against the
 * national register, then the portal) and the calendar, with every failure
 * typed; and `collectors`, one `WasteCollector` per registry entry for
 * `@kliko/core`'s `Calendar`.
 */
import {
  type Address,
  type AddressNotFound,
  AddressRegister,
  Collector,
  CollectorUnavailable,
  type LocatorUnavailable,
  PickupSchedule,
  PickupType,
  PlainDate,
  unresolvedSchedule,
  Upstream
} from "@kliko/core"
import * as Arr from "effect/Array"
import type * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import { KlikoGroepConfig, layer as configLayer, layerConfig, type Options } from "./Config.ts"
import type { NotPublished, UpstreamError } from "./errors.ts"
import { makeAnswers } from "./operations/answers.ts"
import { calendar, type CalendarError } from "./operations/calendar.ts"
import { findAddresses, type FindAddressesError } from "./operations/findAddresses.ts"
import { makeRequester } from "./operations/request.ts"
import { entries, Entry as RegistryEntry, PORTALS } from "./Registry.ts"
import * as Retry from "./Retry.ts"
import * as KlikoGroepPickupType from "./schemas/PickupType.ts"
import type { Entry } from "./schemas/Wire.ts"
import { fakeHttpClient, fakeRegister, type FakeKlikoGroep } from "./Testing.ts"

/** One portal's operations, on its own fixed host and client id. */
export interface Deployment {
  /** The plain address the query names, if the national register lists exactly it and the portal knows it (see `findAddresses`). */
  readonly findAddresses: (query: Address.AddressQuery) => Effect.Effect<Address.Address, FindAddressesError>
  /** The portal's entries (a day and a stream code) for the address in a date range, as far as it has published them. */
  readonly calendar: (query: Collector.ScheduleQuery) => Effect.Effect<ReadonlyArray<Entry>, CalendarError>
}

export interface Interface {
  /**
   * A registry entry's portal, on the entry's own host with its own client id.
   * Entries come from the registry (`Registry.ts`), whose host and id pairs are
   * decoded and checked when it loads; nothing a caller or a response says
   * picks a host.
   */
  readonly deployment: (entry: RegistryEntry) => Deployment
  /** The national address register, for an address a portal does not know where its municipality is `unlisted`. */
  readonly register: AddressRegister.Interface
}

export class KlikoGroep extends Context.Service<KlikoGroep, Interface>()("@kliko/klikogroep/KlikoGroep") {
  /** Live: needs an `HttpClient` and the `AddressRegister`; options from `Config` (`KLIKOGROEP_*`) with defaults. */
  static get layer(): Layer.Layer<KlikoGroep, Config.ConfigError, HttpClient.HttpClient | AddressRegister.AddressRegister> {
    return layer
  }
  /** Live with fixed options merged over the defaults. */
  static layerWith(options: Partial<Options>): Layer.Layer<KlikoGroep, never, HttpClient.HttpClient | AddressRegister.AddressRegister> {
    return layerWith(options)
  }
  /** The real SDK over an in-memory portal and register with these addresses (see `Testing.ts`). */
  static layerTest(fake?: FakeKlikoGroep): Layer.Layer<KlikoGroep> {
    return layerTest(fake)
  }
}

export const make: Effect.Effect<Interface, never, HttpClient.HttpClient | KlikoGroepConfig | AddressRegister.AddressRegister> = Effect.gen(
  function*() {
    const client = yield* HttpClient.HttpClient
    const options = yield* KlikoGroepConfig
    const policy = yield* Retry.Retry
    const register = yield* AddressRegister.AddressRegister
    const requesters = {
      "505": makeRequester(client, PORTALS["505"], options, policy),
      "454": makeRequester(client, PORTALS["454"], options, policy)
    }
    const answers = yield* makeAnswers(requesters)
    return KlikoGroep.of({
      deployment: (entry) => ({
        findAddresses: findAddresses(entry.portal, requesters[entry.portal.clientId], answers, register),
        calendar: calendar(entry.portal, answers)
      }),
      register
    })
  }
)

/**
 * The portal's entries as a collector's schedules: each stream code mapped to
 * its type under the entry's own table (`SKIP` codes dropped), grouped by type
 * with every day once in date order, the municipality's put-out rule attached
 * where it has one. Pure, so the rules are tested without HTTP.
 */
export const toSchedules = (entry: RegistryEntry, list: ReadonlyArray<Entry>): ReadonlyArray<PickupSchedule> => {
  const typed = Arr.getSomes(
    Arr.map(list, (e) => Option.map(KlikoGroepPickupType.fromCode(entry.codes, e.code), (type) => ({ type, code: e.code, date: e.date })))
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
    KlikoGroepPickupType.ScheduleOrder
  )
}

/**
 * What a consumer of `@kliko/core` sees when Kliko Groep or the register
 * fails, or a calendar cannot be answered from: whether asking again may
 * help, and a reason without response content. An outage or a run-out
 * calendar is never reported as "not found" or "no pickups" (an empty one is
 * `no_days_published`, see `toCollector`).
 */
export const toUnavailable = (collector: string, error: UpstreamError | LocatorUnavailable | NotPublished): CollectorUnavailable =>
  Match.valueTags(error, {
    NotPublished: (e) => new CollectorUnavailable({ collector, transient: false, reason: "notPublished", detail: `${e.operation}: no day from today is published yet` }),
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
 * A registry entry as a `WasteCollector`. Kliko Groep names no municipality:
 * the `Calendar` routes an address here only when PDOK puts it in a
 * municipality this entry serves, and the national register confirms the
 * exact address exists. Where the entry names its municipality in `unlisted`
 * (the owner's decision of 20 December 2026), an address the register places
 * there that the portal does not know is `NotListed` with the municipality's
 * reasons, and a unit with a letter or addition `NotListed` with its
 * `unitReason`; never "not found". A known address with no day at all is one
 * collection Kliko cannot date (`no_days_published`), never "no pickups".
 */
export const toCollector = (entry: RegistryEntry, api: Interface): Collector.WasteCollector => {
  const deployment = api.deployment(entry)
  const unavailable = (e: UpstreamError | LocatorUnavailable | NotPublished) => Effect.fail(toUnavailable(entry.name, e))
  const upstream = { TransportError: unavailable, UpstreamHttpError: unavailable, UpstreamDecodeError: unavailable }
  const unlisted = (query: Address.AddressQuery) => <A>(find: Effect.Effect<A, AddressNotFound | CollectorUnavailable>) =>
    Arr.match(entry.unlisted, {
      onEmpty: () => find,
      // A unit gets the entry's `unitReason` (Collector.notListedFor): Kliko never asks for one.
      onNonEmpty: ([first]) => Collector.confirmUnlisted({ collector: entry.name, unlisted: first, register: api.register })(query)(find)
    })
  return {
    id: entry.id,
    cacheVersion: Collector.cacheVersion(cacheRevision, RegistryEntry, entry),
    name: entry.name,
    coverage: { served: entry.served, excluded: entry.excluded, unlisted: entry.unlisted },
    attribution: entry.attribution,
    findAddresses: (query) =>
      unlisted(query)(
        deployment.findAddresses(query).pipe(Effect.map(Arr.of), Effect.catchTags({ ...upstream, LocatorUnavailable: unavailable }))
      ),
    schedules: (query) =>
      deployment.calendar(query).pipe(
        Effect.map((list) => toSchedules(entry, list)),
        // Kliko Groep knows the address but lists no day: never "no pickups", "check with your collector".
        Effect.catchTag("NoDays", () =>
          Effect.succeed([unresolvedSchedule(PickupType.PickupType.cases.Unknown.make({ text: entry.noDaysPublished }), "no_days_published")])),
        Effect.tap((schedules) => {
          const unknown = Arr.filter(schedules, (s) => PickupType.PickupType.guards.Unknown(s.type))
          return Arr.isReadonlyArrayNonEmpty(unknown)
            ? Effect.logDebug("klikogroep entries with an unmapped stream").pipe(
              Effect.annotateLogs({ collector: entry.id, codes: Arr.map(unknown, (s) => PickupType.key(s.type)).join(", ") })
            )
            : Effect.void
        }),
        Effect.catchTags({
          ...upstream,
          NotPublished: unavailable,
          // The Calendar checks the range and passes ids this collector made, so this would be a bug.
          InvalidParameters: (e) => Effect.die(e)
        })
      )
  }
}

/**
 * Kliko Groep as collectors for `Calendar.layer`: one per registry entry. An
 * entry that serves nothing only says why Kliko leaves its municipality out;
 * it is never asked about an address.
 */
export const collectors: Effect.Effect<Arr.NonEmptyReadonlyArray<Collector.WasteCollector>, never, KlikoGroep> = Effect.map(
  Effect.service(KlikoGroep),
  (sdk) => Arr.map(entries, (entry) => toCollector(entry, sdk))
)

export const layer: Layer.Layer<KlikoGroep, Config.ConfigError, HttpClient.HttpClient | AddressRegister.AddressRegister> = Layer
  .effect(KlikoGroep, make).pipe(Layer.provide(layerConfig))

export const layerWith = (
  options: Partial<Options>
): Layer.Layer<KlikoGroep, never, HttpClient.HttpClient | AddressRegister.AddressRegister> =>
  Layer.effect(KlikoGroep, make).pipe(Layer.provide(configLayer(options)))

export const layerTest = (fake?: FakeKlikoGroep): Layer.Layer<KlikoGroep> =>
  layerWith({}).pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, fakeHttpClient(fake))),
    Layer.provide(fakeRegister(fake))
  )
