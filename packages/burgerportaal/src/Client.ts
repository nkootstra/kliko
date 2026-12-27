/**
 * The `Burgerportaal` service: the data API's operations, with every upstream
 * failure typed; and `collectors`, one `WasteCollector` per registry entry
 * (one per BurgerPortaal organisation) for `@kliko/core`'s `Calendar`.
 */
import {
  type Address,
  Collector,
  CollectorUnavailable,
  type Municipality,
  PickupSchedule,
  PickupType,
  PlainDate,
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
import * as Redacted from "effect/Redacted"
import * as Record from "effect/Record"
import { BurgerportaalConfig, layer as configLayer, layerConfig, type Options } from "./Config.ts"
import type { BurgerportaalError, NotConfigured, UpstreamError } from "./errors.ts"
import { calendar, type CalendarError, type Listed } from "./operations/calendar.ts"
import { findAddresses, type FindAddressesError, type Found } from "./operations/findAddresses.ts"
import { declaredFor, endedBeforeTree } from "./operations/endsBeforeTree.ts"
import { makeRequester } from "./operations/request.ts"
import { makeTokens } from "./operations/token.ts"
import { entries, Entry as RegistryEntry } from "./Registry.ts"
import * as Retry from "./Retry.ts"
import * as BurgerportaalPickupType from "./schemas/PickupType.ts"
import type { Entry } from "./schemas/Wire.ts"
import { FAKE_API_KEY, type FakeBurgerportaal, fakeHttpClient } from "./Testing.ts"

export interface Interface {
  /** Whether an API key is set. Without one every operation fails with `NotConfigured` and nothing is asked. */
  readonly configured: boolean
  /** The address the query names, exactly as typed, if the organisation lists it. */
  readonly findAddresses: (organisation: string, query: Address.AddressQuery) => Effect.Effect<Found, FindAddressesError>
  /** The organisation's pickups (a day and a stream code) for the address in a date range, as far as published. */
  readonly calendar: (organisation: string, query: Collector.ScheduleQuery) => Effect.Effect<Listed, CalendarError>
}

export class Burgerportaal extends Context.Service<Burgerportaal, Interface>()("@kliko/burgerportaal/Burgerportaal") {
  /** Live: needs an `HttpClient`; options from `Config` (`BURGERPORTAAL_*`) with defaults. */
  static get layer(): Layer.Layer<Burgerportaal, Config.ConfigError, HttpClient.HttpClient> {
    return layer
  }
  /** Live with fixed options merged over the defaults. */
  static layerWith(options: Partial<Options>): Layer.Layer<Burgerportaal, never, HttpClient.HttpClient> {
    return layerWith(options)
  }
  /** The real SDK over an in-memory BurgerPortaal with these organisations (see `Testing.ts`). */
  static layerTest(fake?: FakeBurgerportaal): Layer.Layer<Burgerportaal> {
    return layerTest(fake)
  }
}

export const make: Effect.Effect<Interface, never, HttpClient.HttpClient | BurgerportaalConfig> = Effect.gen(function*() {
  const client = yield* HttpClient.HttpClient
  const options = yield* BurgerportaalConfig
  const policy = yield* Retry.Retry
  const tokens = yield* makeTokens(client, options, policy)
  const request = makeRequester(client, options, policy, tokens)
  return Burgerportaal.of({
    configured: Option.isSome(options.apiKey),
    findAddresses: findAddresses(request),
    calendar: calendar(request)
  })
})

/**
 * The organisation's pickups as a collector's schedules: each code mapped
 * under the entry's own table (a skipped code dropped), grouped by type with
 * every day once in date order, the collector's put-out rule attached where
 * the registry records one for this municipality (`municipalityCode`, the CBS
 * code BurgerPortaal places the address in), or for every member. Pure, so the
 * rules are tested without HTTP.
 */
export const toSchedules = (
  entry: RegistryEntry,
  municipalityCode: string,
  list: ReadonlyArray<Entry>
): ReadonlyArray<PickupSchedule> => {
  const own = Option.getOrElse(Record.get(entry.putOut.byMunicipality, municipalityCode), () => ({}))
  const ruleFor = (code: string) => Option.orElse(Record.get(own, code), () => Record.get(entry.putOut.everywhere, code))
  // A code that means something else from a day on (`codesFrom`) is read under the table for its own day.
  const changed = entry.codesFrom
  const codesOn = (date: PlainDate.PlainDate) =>
    changed !== undefined && date >= changed.from ? { ...entry.codes, ...changed.codes } : entry.codes
  const typed = Arr.flatMap(list, (e) =>
    Option.match(BurgerportaalPickupType.fromCode(codesOn(e.date), e.fraction), {
      onNone: () => [],
      onSome: (type) => [{ type, code: e.fraction, date: e.date }]
    }))
  const byType = Arr.groupBy(typed, (pickup) => PickupType.key(pickup.type))
  return Arr.sort(
    Arr.map(Record.values(byType), (group): PickupSchedule => {
      const first = Arr.headNonEmpty(group)
      const dates = Arr.dedupe(Arr.sort(Arr.map(group, (pickup) => pickup.date), PlainDate.Order))
      return Option.match(ruleFor(first.code), {
        onNone: () => ({ type: first.type, dates }),
        onSome: (putOut) => ({ type: first.type, dates, putOut })
      })
    }),
    BurgerportaalPickupType.ScheduleOrder
  )
}

/** Why a municipality is answered as not covered when no API key is set. */
export const NOT_CONFIGURED = "Kliko has paused answers from this collector for now."

/**
 * What a consumer of `@kliko/core` sees when BurgerPortaal fails: whether
 * asking again may help, and a reason without response content. An outage, a
 * refused token or a block page is never reported as "not found" or "no
 * pickups".
 */
export const toUnavailable = (collector: string, error: BurgerportaalError): CollectorUnavailable =>
  Match.valueTags(error, {
    NotConfigured: () => new CollectorUnavailable({ collector, transient: false, reason: "switchedOff", detail: "switched off: no API key" }),
    TransportError: (e) => Upstream.toUnavailable(collector, e),
    UpstreamHttpError: (e) => Upstream.toUnavailable(collector, e),
    UpstreamDecodeError: (e) => Upstream.toUnavailable(collector, e)
  })

/** The municipalities the entry answers for, now or from a known day. */
const codesOf = (entry: RegistryEntry): ReadonlyArray<string> =>
  Arr.map([...entry.served, ...Arr.map(entry.starts, (s) => s.municipality)], (m: Municipality.Municipality) => m.code)

/**
 * The revision of this SDK's reading of the upstream: bump it when the same upstream answer would give another
 * address or schedule (a code table, a date rule, an address id format). With the registry entry it makes each
 * collector's cache version, so answers stored under the old reading are never read again.
 * `apps/mcp/test/cacheRevision.test.ts` fails until a change to this SDK's sources is recorded.
 */
export const cacheRevision = 2

/**
 * A registry entry as a `WasteCollector`. The `Calendar` routes an address
 * here only when PDOK puts it in a municipality this entry serves;
 * BurgerPortaal then confirms the exact unit (letter and addition included)
 * and names the municipality itself, which must be one this entry serves.
 */
export const toCollector = (entry: RegistryEntry, api: Interface): Collector.WasteCollector => {
  const unavailable = (e: UpstreamError | NotConfigured) => Effect.fail(toUnavailable(entry.name, e))
  const upstream = { TransportError: unavailable, UpstreamHttpError: unavailable, UpstreamDecodeError: unavailable, NotConfigured: unavailable }
  const elsewhere = (operation: string) =>
    new CollectorUnavailable({ collector: entry.name, transient: false, reason: "outOfArea", detail: `${operation}: the address is in a municipality this collector does not serve` })
  const ours = (code: string) => Arr.contains(codesOf(entry), code)
  return {
    id: entry.id,
    cacheVersion: Collector.cacheVersion(cacheRevision, RegistryEntry, entry),
    name: entry.name,
    coverage: {
      served: entry.served,
      excluded: entry.excluded,
      starts: Arr.map(entry.starts, (s): Collector.Start =>
        s.previous === undefined
          ? { municipality: s.municipality, firstDay: s.firstDay }
          : { municipality: s.municipality, firstDay: s.firstDay, previous: s.previous }),
      ...(entry.treeDayOnly === undefined ? {} : { treeDayOnly: entry.treeDayOnly })
    },
    attribution: entry.attribution,
    findAddresses: (query) =>
      api.findAddresses(entry.organisationId, query).pipe(
        Effect.flatMap((found) => ours(found.municipalityCode) ? Effect.succeed(Arr.of(found.address)) : Effect.fail(elsewhere("address"))),
        Effect.catchTags(upstream)
      ),
    schedules: (query) =>
      api.calendar(entry.organisationId, query).pipe(
        Effect.flatMap((listed): Effect.Effect<ReadonlyArray<PickupSchedule>, CollectorUnavailable> => {
          if (!ours(listed.municipalityCode)) return Effect.fail(elsewhere("calendar"))
          // Nothing listed, or only codes that are no collection at the address (`SKIP`): the same as nothing.
          const nothing = !Arr.some(listed.codes, (code) => Option.isSome(BurgerportaalPickupType.fromCode(entry.codes, code)))
          if (nothing && entry.emptyCalendar === "Unproven") {
            // Shared containers or a calendar not published yet: Kliko can't tell, so never "no pickups".
            return Effect.fail(
              new CollectorUnavailable({ collector: entry.name, transient: false, reason: "noDays", detail: "calendar: no days are listed for this address" })
            )
          }
          const schedules = toSchedules(entry, listed.municipalityCode, listed.entries)
          // Only an entry that declares `endsBeforeTree` for this municipality adds anything: every other answers as before.
          return Effect.succeed(
            declaredFor(entry.endsBeforeTree, listed.municipalityCode) ? [...schedules, ...endedBeforeTree(schedules)] : schedules
          )
        }),
        Effect.tap((schedules) => {
          const unknown = Arr.filter(schedules, (s) => PickupType.PickupType.guards.Unknown(s.type))
          return Arr.isReadonlyArrayNonEmpty(unknown)
            ? Effect.logDebug("burgerportaal entries with an unmapped stream").pipe(
              Effect.annotateLogs({ collector: entry.id, streams: Arr.map(unknown, (s) => PickupType.key(s.type)).join(", ") })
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
 * BurgerPortaal as collectors for `Calendar.layer`: one per registry entry.
 * Without an API key every one is withdrawn: its municipalities are answered
 * as not covered and nothing is asked (the owner's condition).
 */
export const collectorsOf = (
  list: Arr.NonEmptyReadonlyArray<RegistryEntry>
): Effect.Effect<Arr.NonEmptyReadonlyArray<Collector.WasteCollector>, never, Burgerportaal> =>
  Effect.map(
    Effect.service(Burgerportaal),
    (sdk) =>
      Arr.map(list, (entry) => {
        const collector = toCollector(entry, sdk)
        return sdk.configured ? collector : Collector.withdraw(collector, NOT_CONFIGURED)
      })
  )

/** The registry's collectors (see {@link collectorsOf}): each serves only the municipalities its live test proved. */
export const collectors: Effect.Effect<ReadonlyArray<Collector.WasteCollector>, never, Burgerportaal> = collectorsOf(entries)

export const layer: Layer.Layer<Burgerportaal, Config.ConfigError, HttpClient.HttpClient> = Layer.effect(Burgerportaal, make).pipe(
  Layer.provide(layerConfig)
)

export const layerWith = (options: Partial<Options>): Layer.Layer<Burgerportaal, never, HttpClient.HttpClient> =>
  Layer.effect(Burgerportaal, make).pipe(Layer.provide(configLayer(options)))

/** The real SDK over the fake, with the fake's API key set. */
export const layerTest = (fake?: FakeBurgerportaal): Layer.Layer<Burgerportaal> =>
  layerWith({ apiKey: Option.some(Redacted.make(FAKE_API_KEY)) }).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, fakeHttpClient(fake))))
