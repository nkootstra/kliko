/**
 * Caches what collectors answer in a `KeyValueStore`, so repeated questions
 * do not reach the provider. It wraps any {@link WasteCollector}, so every
 * provider gets the same cache without knowing about it.
 *
 * - Postcode-to-municipality answers from the `Locator` are cached per
 *   postcode, like addresses, and served stale while the register is down.
 * - Addresses are cached per collector and normalized query (postcode,
 *   number, letter, addition), as the collector answered; unit selection
 *   still happens per call. A collector may answer per unit, so one unit's
 *   answer never stands in for another's. A "not found" is cached as well,
 *   for less time.
 * - Schedules are cached per collector and address as one window: from the
 *   first of the month `lookbackDays` ago (so the days a calendar has just
 *   run out on are still in it) through `windowDays` after the first of the
 *   current month, but never past the end of next year unless a question can
 *   reach further (`horizonDays` ahead, on 31 December): no question reaches
 *   the year after next, which no collector has published in November and
 *   December, so a collector asked one year per request is not asked for it.
 *   Any range inside the window is answered from it; a range outside it goes
 *   to the collector.
 * - A collector may name `emptyScheduleFresh` (Ximmio does): a window from it
 *   that lists no pickup at all is believed only that long, and is never served
 *   stale, because its empty answer can also be an outage.
 * - A schedule window fetched in an earlier year (in Amsterdam) is refetched
 *   on its first question after New Year's midnight, however young: some
 *   collectors cut their answer by the year it is read in, so a window from 31
 *   December can lack January's days that the collector gives on 1 January.
 *   For the same reason a question after midnight never joins a shared read
 *   begun before it. Such a read, finishing late, does not write over a window
 *   fetched after midnight, as far as a store read just before its write can
 *   tell: best effort, since the read and the write are not atomic and the
 *   store is eventually consistent across locations. A miss leaves last year's
 *   window stored, which is never fresh, so it is read again at once and served
 *   only during an outage.
 * - Every entry records when it was fetched. Past `fresh` it is refetched; if
 *   that refetch fails transiently, the entry is served until `staleFor`. During
 *   such an outage a stored window may fall short of a question's far end by up
 *   to `ceil((fresh + staleFor) / 1 day)` days (8): over New Year, `knownUntil`
 *   asks a day past a window fetched in late December. It is served for what it
 *   covers, not refused.
 * - Given `refreshAfter`, a schedule window answered from the store that is
 *   older than it is answered as it is (it is still fresh) and read again
 *   through `defer`, so the next question finds a young one. At most once per
 *   window every {@link REFRESH_PAUSE} in one isolate, and after a refresh that
 *   stored nothing not for {@link REFRESH_PAUSE_UNSTORED}. A refresh that fails
 *   changes nothing. One that comes back empty never replaces a window that
 *   still lists a pickup from today on (nor does a doubtfully empty one, from
 *   an `emptyScheduleFresh` collector): the stored window stays fresh until its
 *   time is up, and then the ordinary read decides, as without a refresh.
 * - The ordinary read does not believe an empty window at once either, when the
 *   stored one still lists a pickup from today on and is young enough to serve
 *   in an outage (`fresh + staleFor`): an outage can answer empty (Ximmio, 18
 *   December 2026). The stored window is kept and marked with when the empty
 *   answer came (`emptySince`); once that mark is stored, it is answered from
 *   the store for {@link EMPTY_CONFIRM}, with no request (but read again after
 *   New Year's midnight, as any window). The first read at least that long
 *   after the empty answer decides: empty again, it is believed and stored
 *   like any window (an `emptyScheduleFresh` collector's for that long only);
 *   with days, they are stored. So a home that really lost its pickups shows
 *   its old days for up to an hour, for one extra request. A location that
 *   does not see the mark yet (KV's lag) marks again, so the hour can end that
 *   much later. While the mark cannot be stored, every question reads again
 *   and keeps the window, as in an outage, until writes work and the hour ends.
 *   A first lookup, or a stored window with no day from today on (a calendar
 *   that ran out, as on 1 January), takes the empty answer at once, as before.
 * - Nothing readable is stored: keys are HMACs and values are encrypted
 *   (see `SealedStore.ts`), so the store never holds a postcode or address.
 * - The cache never fails a request: store errors and undecodable entries
 *   count as misses and are logged.
 * - Within one request (`perRequest`), each schedule window is read once:
 *   later questions about the same address are answered from what that read
 *   returned, a failure included (it is replayed, not asked again). Nothing
 *   is remembered past the request, so freshness is always judged against
 *   the store.
 * - Writes go through `defer`, so a host can finish them after the answer is
 *   sent (the Worker hands them to `waitUntil`). By default they run inline.
 * - Concurrent misses for the same thing share one fetch (`coalesce`, see
 *   `InFlight.ts`): the collector (or register) is asked once, and its answer
 *   written once, for the postcode, the address query or the schedule
 *   window, however many requests miss it at the same moment. Only the miss
 *   path is shared: a hit reads the store exactly as before. Nothing is kept
 *   once the fetch settles, so freshness is unchanged; keys are the cache
 *   keys above, so two addresses (or units) never share.
 */
import * as Arr from "effect/Array"
import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import * as DateTime from "effect/DateTime"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import { Aead, Mac, SecureRandom } from "effect/crypto"
import * as Layer from "effect/Layer"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import type { KeyValueStore } from "effect/persistence/KeyValueStore"
import * as Record from "effect/Record"
import type * as Redacted from "effect/Redacted"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import { Address, type AddressQuery } from "./Address.ts"
import * as CallEvents from "./CallEvents.ts"
import * as InFlight from "./InFlight.ts"
import { notFoundFor, type ScheduleQuery, type WasteCollector } from "./Collector.ts"
import { type AddressNotFound, CollectorUnavailable, type FailureReason, LocatorUnavailable, type NotListed } from "./errors.ts"
import type * as Locator from "./Locator.ts"
import { Municipality } from "./Municipality.ts"
import type { PostCode } from "./PostCode.ts"
import { PickupSchedule } from "./PickupSchedule.ts"
import * as PlainDate from "./PlainDate.ts"
import * as SealedStore from "./SealedStore.ts"

export class ResponseCache extends Context.Service<ResponseCache, {
  /** The same collector, answering from the cache where it can. */
  readonly wrap: (collector: WasteCollector) => WasteCollector
  /** The same locator, answering from the cache where it can. */
  readonly wrapLocator: (locator: Locator.Interface) => Locator.Interface
}>()("@kliko/core/ResponseCache") {}

export interface Options {
  /** Address answers are refetched after this. */
  readonly addressFresh: Duration.Duration
  /** A "not found" is believed for this long. */
  readonly notFoundFresh: Duration.Duration
  /** Schedules are refetched after this. */
  readonly scheduleFresh: Duration.Duration
  /** A schedule window older than this is read again after it is used, before it expires. Unset: only once it has expired. */
  readonly refreshAfter: Duration.Duration | undefined
  /** How long past `fresh` an entry may still be served when the collector is down. */
  readonly staleFor: Duration.Duration
  /** How far the schedule window ends, counted from the first of the current month. */
  readonly windowDays: number
  /**
   * The furthest any question looks ahead from today: the window ends at the end of next year when that is
   * sooner than `windowDays`, but never before today plus this.
   */
  readonly horizonDays: number
  /** How far back the schedule window starts: the first of the month this many days ago. */
  readonly lookbackDays: number
  /** Bump to orphan every stored entry after a format change. */
  readonly keyPrefix: string
  /**
   * Runs a cache write. The default runs it inline; a host may finish it
   * after the answer is sent instead. A write never fails, so neither may this.
   */
  readonly defer: (write: Effect.Effect<void>) => Effect.Effect<void>
  /** Share one in-flight fetch between concurrent misses for the same thing. Off: each asks on its own. */
  readonly coalesce: boolean
  /** How a shared fetch runs and how long others wait for it (`InFlight.Options`); the Worker passes `waitUntil` as `detach`. */
  readonly inFlight: Partial<InFlight.Options>
}

/**
 * Assumptions, not facts: addresses change rarely; collectors publish a year
 * at a time and move dates for holidays, which they announce weeks ahead.
 */
export const defaults: Options = {
  addressFresh: Duration.days(30),
  notFoundFresh: Duration.hours(1),
  scheduleFresh: Duration.hours(12),
  refreshAfter: undefined,
  staleFor: Duration.days(7),
  windowDays: 430,
  // As far ahead as any Calendar question reaches (`Calendar.MAX_RANGE_DAYS`).
  horizonDays: 366,
  // As far back as the Calendar looks for the last published day (`Calendar.LOOKBACK_DAYS`).
  lookbackDays: 62,
  // Bumped when what a stored entry means changes (v3: waste-type mappings), so old entries become misses.
  keyPrefix: "kliko:v3:",
  defer: (write) => write,
  coalesce: true,
  inFlight: {}
}

/**
 * How long one isolate waits before it refreshes the same window again: longer than KV takes to show a write
 * everywhere (about a minute), so questions that still read the old window do not each ask the collector.
 */
export const REFRESH_PAUSE: Duration.Duration = Duration.minutes(5)

/**
 * How long one isolate waits before it refreshes a window again after a refresh of it stored nothing: it failed, or
 * its answer was not to replace the window (empty while the window lists days ahead, or doubtfully empty). An outage,
 * a rate limit or a collector answering empty then costs a few attempts per address a day, not one every
 * {@link REFRESH_PAUSE}. The window it was to renew is still fresh meanwhile; once it expires, the ordinary read asks.
 */
export const REFRESH_PAUSE_UNSTORED: Duration.Duration = Duration.hours(1)

/**
 * How long an empty answer does not replace a stored window that still lists days ahead: the stored window is
 * answered meanwhile, and the first read after it decides. Longer than the empty answers seen in an outage (about
 * four minutes at Ximmio), as long as a "not found" is believed, and short enough that a home whose pickups really
 * stopped shows that the same hour.
 */
export const EMPTY_CONFIRM: Duration.Duration = Duration.hours(1)

/** A schedule window as one request saw it: its bounds and what the collector lists in them. */
interface ScheduleWindow {
  readonly from: PlainDate.PlainDate
  readonly to: PlainDate.PlainDate
  readonly schedules: ReadonlyArray<PickupSchedule>
  /** Served stale during an outage. Held in memory for one request, never stored. */
  readonly stale?: boolean
}

/** The schedule windows one request has read, by cache key, each settled once. */
type Windows = Record.ReadonlyRecord<string, Deferred.Deferred<ScheduleWindow, CollectorUnavailable>>
type Seen = Ref.Ref<Windows>

/**
 * The current request's windows. The default, outside any request, remembers
 * nothing: every question reads the store.
 */
const CurrentRequest = Context.Reference<Option.Option<Seen>>("@kliko/core/ResponseCache/CurrentRequest", {
  defaultValue: () => Option.none()
})

/**
 * Runs `effect` as one request: each schedule window it asks about is read
 * from the store (or the collector) once, and forgotten when it ends.
 */
export const perRequest = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  Effect.flatMap(
    Ref.make<Windows>({}),
    (seen) => Effect.provideService(effect, CurrentRequest, Option.some(seen))
  )

const AddressEntry = Schema.Struct({
  fetchedAt: Schema.DateTimeUtcFromMillis,
  addresses: Schema.Array(Address)
})

const ScheduleEntry = Schema.Struct({
  fetchedAt: Schema.DateTimeUtcFromMillis,
  from: PlainDate.PlainDate,
  to: PlainDate.PlainDate,
  schedules: Schema.Array(PickupSchedule),
  /** When the collector first answered empty over this window's days ahead ({@link EMPTY_CONFIRM}). */
  emptySince: Schema.optionalKey(Schema.DateTimeUtcFromMillis)
})

const MunicipalityEntry = Schema.Struct({
  fetchedAt: Schema.DateTimeUtcFromMillis,
  municipalities: Schema.Array(Municipality)
})

const AddressJson = Schema.fromJsonString(AddressEntry)
const MunicipalityJson = Schema.fromJsonString(MunicipalityEntry)
const ScheduleJson = Schema.fromJsonString(ScheduleEntry)

/** Keeps the dates of a cached window that fall inside `[from, to]`, dropping types left empty. */
const slice = (schedules: ReadonlyArray<PickupSchedule>, from: PlainDate.PlainDate, to: PlainDate.PlainDate) =>
  Arr.filter(
    Arr.map(schedules, (schedule): PickupSchedule => ({
      ...schedule,
      dates: Arr.filter(schedule.dates, (date) => date >= from && date <= to)
    })),
    // A schedule Kliko cannot date has no dates, but it is still part of the answer.
    (schedule) => schedule.unresolved !== undefined || Arr.isReadonlyArrayNonEmpty(schedule.dates)
  )

/** Whether a window lists a pickup on `today` or later, or one Kliko cannot date. */
const listsAhead = (schedules: ReadonlyArray<PickupSchedule>, today: PlainDate.PlainDate): boolean =>
  Arr.some(schedules, (schedule) => schedule.unresolved !== undefined || Arr.some(schedule.dates, (date) => date >= today))

/** Whether a window lists no pickup at all: no dated schedule and none Kliko cannot date. */
const isEmpty = (schedules: ReadonlyArray<PickupSchedule>): boolean =>
  !Arr.some(schedules, (schedule) => schedule.unresolved !== undefined || Arr.isReadonlyArrayNonEmpty(schedule.dates))

/** Which lookup a {@link CallEvents} event is about: never its key. */
interface Lookup {
  readonly source: string
  readonly kind: CallEvents.Kind
}

/** Records how `lookup` was answered, for the current call's log line (nothing outside one). */
const noted = (lookup: Lookup, outcome: Exclude<CallEvents.Outcome, "fail">) => CallEvents.record({ ...lookup, outcome })

/** Records how `lookup` was answered and how long it waited on upstream since `start` (Clock milliseconds). */
const timed = (lookup: Lookup, outcome: Exclude<CallEvents.Outcome, "fail">, start: number) => timedAs(lookup, { outcome }, start)

/** How a lookup ended: a `fail` always with its reason (the enum alone), any other outcome without one. */
type Ended =
  | { readonly outcome: Exclude<CallEvents.Outcome, "fail"> }
  | { readonly outcome: "fail"; readonly reason: FailureReason }

/** {@link timed} for a lookup that failed ({@link failedAs}), its reason recorded with it. */
const timedAs = (lookup: Lookup, ended: Ended, start: number) => Effect.flatMap(Clock.currentTimeMillis, (end) => CallEvents.record({ ...lookup, ...ended, ms: end - start }))

/**
 * Where the schedule window ends: `windowDays` after the first of this month, cut back to the end of next year
 * (from November, when it would reach the year after next), but never before `horizonDays` from today.
 */
export const windowEnd = (
  today: PlainDate.PlainDate,
  options: { readonly windowDays: number; readonly horizonDays: number }
): PlainDate.PlainDate => {
  const full = PlainDate.addDays(PlainDate.firstOfMonth(today), options.windowDays)
  const endOfNextYear = Option.getOrElse(
    PlainDate.fromParts({ year: PlainDate.toParts(today).year + 1, month: 12, day: 31 }),
    () => full
  )
  const horizon = PlainDate.addDays(today, options.horizonDays)
  const needed = endOfNextYear < horizon ? horizon : endOfNextYear
  return needed < full ? needed : full
}

/** A cached value and when it was fetched. */
interface Entry<A> {
  readonly fetchedAt: DateTime.Utc
  readonly value: A
}

/** What a fetch answered: `kept` when it answered the stored window instead of what the collector said. */
type Fetched<A> = InFlight.Taken<A> & { readonly kept?: true }

/** How a lookup that fetched was answered: what it fetched (`miss`), another's fetch (`shared`) or the store (`stale`). */
const fetchedAs = (taken: Fetched<unknown>): Exclude<CallEvents.Outcome, "fail"> => taken.kept === true ? "stale" : taken.shared ? "shared" : "miss"

export const make = Effect.fn("ResponseCache.make")(function*(
  options: Partial<Options> & { readonly secret: Redacted.Redacted<SealedStore.CacheSecret> }
) {
  const settings = { ...defaults, ...options }
  const store = yield* SealedStore.make({ secret: options.secret, prefix: settings.keyPrefix })
  const shared = <A, E>() => settings.coalesce ? InFlight.make<A, E>(settings.inFlight) : Effect.succeed(InFlight.none<A, E>())
  const locatorFetches = yield* shared<ReadonlyArray<Municipality>, LocatorUnavailable>()
  const addressFetches = yield* shared<Arr.NonEmptyReadonlyArray<Address>, AddressNotFound | NotListed | CollectorUnavailable>()
  const windowFetches = yield* shared<ScheduleWindow, CollectorUnavailable>()

  /**
   * Until when (epoch milliseconds) this isolate refreshes no window again, by key: {@link REFRESH_PAUSE} from the
   * start of a refresh, {@link REFRESH_PAUSE_UNSTORED} from one that stored nothing. Keys hold an address id, so this stays
   * in memory: never stored or logged. Entries past their time go at the next refresh, or with the isolate.
   */
  const refreshes = yield* Ref.make<Record.ReadonlyRecord<string, number>>({})

  /** Whether `key` may be refreshed now, noting that it is: one held back until later is not. */
  const claimRefresh = (key: string): Effect.Effect<boolean> =>
    Effect.flatMap(Clock.currentTimeMillis, (now) =>
      Ref.modify(refreshes, (every) => {
        const held = Record.filter(every, (until) => now < until)
        return Record.has(held, key) ? [false, held] as const : [true, { ...held, [key]: now + Duration.toMillis(REFRESH_PAUSE) }] as const
      }))

  /** Holds `key` back for {@link REFRESH_PAUSE_UNSTORED} from now: its refresh stored nothing. */
  const holdUnstored = (key: string): Effect.Effect<void> =>
    Effect.flatMap(Clock.currentTimeMillis, (now) =>
      Ref.update(refreshes, (every) => ({ ...every, [key]: now + Duration.toMillis(REFRESH_PAUSE_UNSTORED) })))

  const read = <A>(key: string, codec: Schema.Codec<A, string, never, never>) =>
    store.get(key).pipe(
      Effect.flatMap((raw) =>
        raw === undefined ? Effect.succeedNone : Effect.asSome(Schema.decodeEffect(codec)(raw))
      ),
      Effect.tapError((error) => Effect.logWarning("ResponseCache: ignoring unreadable entry", { reason: error._tag })),
      Effect.orElseSucceed(() => Option.none<A>())
    )

  /** Stores `value`; given `keep`, not over a stored entry it keeps, read when the deferred write runs. */
  const write = <A>(key: string, codec: Schema.Codec<A, string, never, never>, value: A, keep?: (stored: A) => boolean) => {
    const set = Schema.encodeEffect(codec)(value).pipe(
      Effect.flatMap((raw) => store.set(key, raw)),
      Effect.tapError((error) => Effect.logWarning("ResponseCache: write failed", { reason: error._tag })),
      Effect.ignore
    )
    const guarded = keep === undefined ? set : Effect.flatMap(read(key, codec), (stored) => Option.exists(stored, keep) ? Effect.void : set)
    return Effect.flatMap(InFlight.isCurrent, (current) => current ? settings.defer(guarded) : Effect.void)
  }

  /** The year in Amsterdam an entry was fetched in. */
  const yearOf = (fetchedAt: DateTime.Utc) => PlainDate.toParts(PlainDate.fromDateTime(fetchedAt, PlainDate.amsterdam())).year

  /** Whether an entry fetched at `fetchedAt` is younger than `limit`. */
  const within = (fetchedAt: DateTime.Utc, limit: Duration.Duration) =>
    Effect.map(DateTime.now, (now) => Duration.isLessThanOrEqualTo(DateTime.distance(fetchedAt, now), limit))

  /**
   * Runs `fetch`. When the collector is down (a transient failure), serves
   * `stale` instead if it is younger than `fresh + staleFor`; otherwise the
   * failure stands.
   */
  const orStale = <A, E extends AddressNotFound | NotListed | CollectorUnavailable | LocatorUnavailable>(
    fetch: Effect.Effect<Fetched<A>, E>,
    stale: Option.Option<Entry<A>>,
    fresh: Duration.Duration,
    lookup: Lookup
  ): Effect.Effect<A, E> =>
    // A request that took another's in-flight fetch logs it as `shared`; the one that fetched, as `miss`; one answered
    // from the store instead of what it fetched, as `stale`.
    Effect.flatMap(Clock.currentTimeMillis, (start) =>
      Effect.catch(Effect.flatMap(fetch, (taken) => Effect.as(timed(lookup, fetchedAs(taken), start), taken.value)), (error) =>
        Effect.gen(function*() {
          const usable = yield* Option.match(stale, {
            onNone: () => Effect.succeedNone,
            onSome: (entry) =>
              isOutage(error)
                ? Effect.map(within(entry.fetchedAt, Duration.sum(fresh, settings.staleFor)), (ok) =>
                  ok ? Option.some(entry.value) : Option.none())
                : Effect.succeedNone
          })
          // An answer ("not found", "not listed") is a miss like any other; an unavailable collector is a failure.
          return yield* Option.match(usable, {
            onNone: () => Effect.andThen(timedAs(lookup, failedAs(error), start), Effect.fail(error)),
            onSome: (value) =>
              Effect.as(
                Effect.andThen(timed(lookup, "stale", start), Effect.logWarning("ResponseCache: collector failed, serving a stale entry")),
                value
              )
          })
        })))

  /**
   * The window this request already holds under `key` if it covers the
   * query, else `load`'s, which later questions in the request then share.
   *
   * A failed load is held too: for the rest of the request every question
   * about that window gets the same failure (an outage, say), and the store
   * and the collector are not asked again until the next request.
   *
   * A stale window is held for questions it falls short of by up to the days
   * a window can be stale, so an outage asks the collector once per request.
   *
   * A held window that does not cover the query (an older stored entry, near
   * the end of its range) is replaced by the one `load` returns, which covers
   * the whole current window; if that load fails, the held window stays for
   * the questions it covers.
   */
  const once = (
    seen: Seen,
    key: string,
    load: Effect.Effect<ScheduleWindow, CollectorUnavailable>,
    covers: (window: ScheduleWindow) => boolean
  ): Effect.Effect<ScheduleWindow, CollectorUnavailable> =>
    // Registering `mine` and starting the load that settles it happen together, uninterruptibly: a window registered
    // with no load behind it would leave every later question in the request waiting on it for good.
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function*() {
        const mine = yield* Deferred.make<ScheduleWindow, CollectorUnavailable>()
        const held = yield* Ref.modify(seen, (windows) =>
          Option.match(Record.get(windows, key), {
            onSome: (theirs) => [Option.some(theirs), windows] as const,
            onNone: () => [Option.none(), { ...windows, [key]: mine }] as const
          }))
        const wider = Effect.tap(load, (window) =>
          Effect.andThen(Deferred.succeed(mine, window), Ref.update(seen, (windows) => ({ ...windows, [key]: mine }))))
        return yield* Option.match(held, {
          // An interrupted load settles `mine` as interrupted, so a waiter is released either way.
          onNone: () => Effect.andThen(Deferred.into(restore(load), mine), restore(Deferred.await(mine))),
          onSome: (theirs) =>
            restore(Effect.flatMap(Deferred.await(theirs), (window) => covers(window) ? Effect.succeed(window) : wider))
        })
      }))

  const wrap = (collector: WasteCollector): WasteCollector => {
    // The collector's version is in every key, its length first so no version and rest can read as another: an
    // answer stored under other rules is never found again, so neither the fresh nor the stale path can serve it.
    const own = `${collector.id}:${collector.cacheVersion.length}:${collector.cacheVersion}`
    const findAddresses = Effect.fn("ResponseCache.findAddresses")(function*(query: AddressQuery) {
      // Every part of the query, addition included: a collector may answer per unit, so one
      // unit's "not found" must never answer for the bare number or another unit.
      const key =
        `${own}:address:${query.postCode}:${query.houseNumber}:${query.houseLetter ?? ""}:${query.addition ?? ""}`
      const cached = yield* read(key, AddressJson)
      const hit = yield* Option.match(cached, {
        onNone: () => Effect.succeedNone,
        onSome: (entry) =>
          Effect.map(
            within(
              entry.fetchedAt,
              Arr.isReadonlyArrayNonEmpty(entry.addresses) ? settings.addressFresh : settings.notFoundFresh
            ),
            (ok) => ok ? Option.some(entry.addresses) : Option.none<ReadonlyArray<Address>>()
          )
      })
      const lookup: Lookup = { source: collector.id, kind: "address" }
      if (Option.isSome(hit)) {
        yield* noted(lookup, "hit")
        const addresses = hit.value
        return Arr.isReadonlyArrayNonEmpty(addresses) ? addresses : yield* notFoundFor(query)
      }

      const fetchedAt = yield* DateTime.now
      // `NotListed` is not stored: the next question asks again (one page and one register lookup), so a home the
      // collector adds to its calendar gets its days at once.
      return yield* collector.findAddresses(query).pipe(
        Effect.tap((addresses) => write(key, AddressJson, { fetchedAt, addresses })),
        Effect.tapErrorTag("AddressNotFound", () => write(key, AddressJson, { fetchedAt, addresses: [] })),
        (fetch) => addressFetches.take(key, fetch, { expired: () => waitedTooLong(collector.name) }),
        (fetch) =>
          orStale(
            fetch,
            Option.flatMap(cached, (entry) =>
              Arr.isReadonlyArrayNonEmpty(entry.addresses)
                ? Option.some({ fetchedAt: entry.fetchedAt, value: entry.addresses })
                : Option.none()),
            settings.addressFresh,
            lookup
          )
      )
    })

    const schedules = Effect.fn("ResponseCache.schedules")(function*(query: ScheduleQuery) {
      const today = yield* PlainDate.today()
      const from = PlainDate.firstOfMonth(PlainDate.addDays(today, -settings.lookbackDays))
      const to = windowEnd(today, settings)
      const lookup: Lookup = { source: collector.id, kind: "schedule" }
      if (query.from < from || query.to > to) {
        const start = yield* Clock.currentTimeMillis
        return yield* Effect.tap(collector.schedules(query), () => timed(lookup, "uncached", start)).pipe(
          Effect.tapError((error) => timedAs(lookup, failedAs(error), start))
        )
      }

      const key = `${own}:schedule:${query.addressId}`
      // In an outage a stored window may fall short of the far end by the days a window can be stale.
      const staleDays = Math.ceil(Duration.toDays(Duration.sum(settings.scheduleFresh, settings.staleFor)))
      // A collector whose empty answer can be an outage (`emptyScheduleFresh`): an empty window is believed only
      // briefly and never served stale, so a wrong "no pickups" cannot outlive the outage that caused it.
      const doubtful = (entry: { readonly schedules: ReadonlyArray<PickupSchedule> }) =>
        collector.emptyScheduleFresh !== undefined && isEmpty(entry.schedules)
      /** The whole window from the collector, shared with concurrent questions and stored if `storable`. */
      const fetchWindow = (storable: (window: ScheduleWindow) => boolean) =>
        Effect.flatMap(DateTime.now, (fetchedAt) =>
          collector.schedules({ ...query, from, to }).pipe(
            Effect.map((schedules): ScheduleWindow => ({ from, to, schedules })),
            // A read begun before New Year's midnight and ended after it does not write over a window read since: best
            // effort (a store read just before the write, only for such a read; see the header).
            Effect.tap((window) =>
              Effect.flatMap(DateTime.now, (now) =>
                storable(window)
                  ? write(
                    key,
                    ScheduleJson,
                    { fetchedAt, from, to, schedules: window.schedules },
                    yearOf(now) > yearOf(fetchedAt) ? (stored) => yearOf(stored.fetchedAt) > yearOf(fetchedAt) : undefined
                  )
                  : Effect.void)
            ),
            // A window fetched for another day's bounds (across midnight) is used only if it covers this question.
            // A read begun in an earlier year is never joined (its key holds the year): as for the store above,
            // last year's answer can lack days that are shown now.
            (fetch) =>
              windowFetches.take(`${key}:${PlainDate.toParts(today).year}`, fetch, {
                expired: () => waitedTooLong(collector.name),
                usable: (w) => w.from <= query.from && w.to >= query.to
              })
          ))
      /**
       * Reads a window past `refreshAfter` again, after the answer (`defer`). Not part of the call that set it off,
       * and never its failure: the stored window stays, fresh until its time is up.
       */
      /** Whether a refreshed window may replace `entry`: not doubtfully empty, nor empty while `entry` lists days ahead. */
      const renews = (entry: { readonly schedules: ReadonlyArray<PickupSchedule> }) => (window: ScheduleWindow): boolean =>
        !doubtful(window) && !(isEmpty(window.schedules) && listsAhead(entry.schedules, today))
      const refreshAhead = (entry: { readonly fetchedAt: DateTime.Utc; readonly schedules: ReadonlyArray<PickupSchedule> }): Effect.Effect<void> =>
        settings.refreshAfter === undefined
          ? Effect.void
          : Effect.flatMap(within(entry.fetchedAt, settings.refreshAfter), (young) =>
            young ? Effect.void : Effect.flatMap(claimRefresh(key), (mine) =>
              mine
                ? settings.defer(CallEvents.unrecorded(fetchWindow(renews(entry)).pipe(
                  Effect.matchEffect({
                    onFailure: (error) =>
                      Effect.andThen(
                        holdUnstored(key),
                        Effect.logInfo("ResponseCache: refresh ahead failed", { source: collector.id, reason: error.reason })
                      ),
                    onSuccess: (taken) =>
                      renews(entry)(taken.value)
                        ? Effect.logInfo("ResponseCache: refreshed ahead", { source: collector.id })
                        : Effect.andThen(holdUnstored(key), Effect.logInfo("ResponseCache: refresh ahead kept the stored window", { source: collector.id }))
                  })
                )))
                : Effect.void))
      /** The window from the store if it covers the query and is fresh, else from the collector. */
      const load = Effect.gen(function*() {
        const stored = yield* read(key, ScheduleJson)
        const covering = Option.filter(
          stored,
          (entry) => entry.from <= query.from && entry.to >= query.to
        )
        const freshFor = (entry: { readonly schedules: ReadonlyArray<PickupSchedule> }) =>
          collector.emptyScheduleFresh !== undefined && isEmpty(entry.schedules) ? collector.emptyScheduleFresh : settings.scheduleFresh
        const staleCovering = Option.filter(
          stored,
          (entry) => entry.from <= query.from && entry.to >= PlainDate.addDays(query.to, -staleDays) && !doubtful(entry)
        )
        // A window fetched in an earlier year is never fresh: collectors cut their answers by the year it was
        // fetched in (Reinis, Amsterdam), so last year's window can lack days that are shown now.
        const thisYear = (entry: { readonly fetchedAt: DateTime.Utc }) => yearOf(entry.fetchedAt) === PlainDate.toParts(today).year
        const fresh = yield* Option.match(Option.filter(covering, thisYear), {
          onNone: () => Effect.succeedNone,
          onSome: (entry) =>
            Effect.map(
              within(entry.fetchedAt, freshFor(entry)),
              (ok) => ok ? Option.some(entry) : Option.none()
            )
        })
        if (Option.isSome(fresh)) {
          yield* noted(lookup, "hit")
          yield* refreshAhead(fresh.value)
          return fresh.value
        }

        // A window that lists days ahead and could be served in an outage is not replaced by an empty answer at once.
        const now = yield* DateTime.now
        const keepable = Option.filter(
          staleCovering,
          (entry) =>
            listsAhead(entry.schedules, today) &&
            Duration.isLessThanOrEqualTo(DateTime.distance(entry.fetchedAt, now), Duration.sum(settings.scheduleFresh, settings.staleFor))
        )
        const marked = Option.flatMap(keepable, (entry) => Option.fromUndefinedOr(entry.emptySince))
        const confirming = Option.exists(marked, (since) => Duration.isLessThan(DateTime.distance(since, now), EMPTY_CONFIRM))
        // Within the hour the kept window is a store hit, as any fresh one; but not across New Year's midnight, after
        // which a window is read again however young (see the header).
        if (confirming && Option.exists(marked, (since) => yearOf(since) === PlainDate.toParts(today).year) && Option.isSome(keepable)) {
          yield* noted(lookup, "hit")
          return { ...keepable.value, stale: true }
        }
        // Empty again at least EMPTY_CONFIRM after the first empty answer: believed.
        const contradicts = (window: ScheduleWindow) => isEmpty(window.schedules) && Option.isSome(keepable) && (Option.isNone(marked) || confirming)

        return yield* fetchWindow((window) => !contradicts(window)).pipe(
          // Decided after the shared fetch, so a request that joined another's empty read keeps the stored window too.
          Effect.flatMap((taken): Effect.Effect<Fetched<ScheduleWindow>> =>
            Option.match(Option.filter(keepable, () => contradicts(taken.value)), {
              onNone: () => Effect.succeed(taken),
              onSome: (entry) =>
                write(
                  key,
                  ScheduleJson,
                  { fetchedAt: entry.fetchedAt, from: entry.from, to: entry.to, schedules: entry.schedules, emptySince: now },
                  // Never over an earlier mark, which would restart its hour, nor over another window stored meanwhile.
                  (stored) => stored.emptySince !== undefined || !DateTime.Equivalence(stored.fetchedAt, entry.fetchedAt)
                ).pipe(
                  Effect.andThen(Effect.logInfo("ResponseCache: kept a window with days ahead over an empty answer", { source: collector.id })),
                  Effect.as({ value: { ...entry, stale: true }, shared: taken.shared, kept: true as const })
                )
            })
          ),
          (fetch) =>
            orStale(
              fetch,
              Option.map(staleCovering, (entry) => ({ fetchedAt: entry.fetchedAt, value: { ...entry, stale: true } })),
              settings.scheduleFresh,
              lookup
            )
        )
      })
      const window = yield* Option.match(yield* CurrentRequest, {
        onNone: () => load,
        onSome: (seen) =>
          once(
            seen,
            key,
            load,
            (w) => w.from <= query.from && w.to >= (w.stale === true ? PlainDate.addDays(query.to, -staleDays) : query.to)
          )
      })
      return slice(window.schedules, query.from, query.to)
    })

    return {
      id: collector.id,
      cacheVersion: collector.cacheVersion,
      name: collector.name,
      coverage: collector.coverage,
      ...(collector.attribution === undefined ? {} : { attribution: collector.attribution }),
      // Passed through so the wrapped collector still says what its empty answers mean; nothing reads it after the cache today.
      ...(collector.emptyScheduleFresh === undefined ? {} : { emptyScheduleFresh: collector.emptyScheduleFresh }),
      // Read by the Calendar when it answers, after the cache: the stored answer is the collector's own.
      ...(collector.emptyInJanuary === undefined ? {} : { emptyInJanuary: collector.emptyInJanuary }),
      findAddresses,
      schedules
    }
  }

  const wrapLocator = (locator: Locator.Interface): Locator.Interface => {
    const municipalities = Effect.fn("ResponseCache.municipalities")(function*(postCode: PostCode) {
      const key = `locator:${locator.name}:${postCode}`
      const cached = yield* read(key, MunicipalityJson)
      const hit = yield* Option.match(cached, {
        onNone: () => Effect.succeedNone,
        onSome: (entry) =>
          Effect.map(
            within(
              entry.fetchedAt,
              Arr.isReadonlyArrayNonEmpty(entry.municipalities) ? settings.addressFresh : settings.notFoundFresh
            ),
            (ok) => ok ? Option.some(entry.municipalities) : Option.none<ReadonlyArray<Municipality>>()
          )
      })
      const lookup: Lookup = { source: locator.name, kind: "municipality" }
      if (Option.isSome(hit)) return yield* Effect.as(noted(lookup, "hit"), hit.value)

      const fetchedAt = yield* DateTime.now
      return yield* locator.municipalities(postCode).pipe(
        Effect.tap((found) => write(key, MunicipalityJson, { fetchedAt, municipalities: found })),
        (fetch) =>
          locatorFetches.take(key, fetch, {
            expired: () => new LocatorUnavailable({ locator: locator.name, transient: true, reason: "waitedTooLong", detail: WAITED_TOO_LONG })
          }),
        (fetch) =>
          orStale(
            fetch,
            Option.flatMap(cached, (entry) =>
              Arr.isReadonlyArrayNonEmpty(entry.municipalities)
                ? Option.some({ fetchedAt: entry.fetchedAt, value: entry.municipalities })
                : Option.none()),
            settings.addressFresh,
            lookup
          )
      )
    })
    return { name: locator.name, municipalities }
  }

  return ResponseCache.of({ wrap, wrapLocator })
})

/** Only an outage justifies stale data; an answer such as "not found" does not. */
/** Why a request that waited on another's fetch past `InFlight`'s deadline has no answer: an outage, never "not found". */
const WAITED_TOO_LONG = "a shared lookup did not finish in time"
const waitedTooLong = (collector: string) => new CollectorUnavailable({ collector, transient: true, reason: "waitedTooLong", detail: WAITED_TOO_LONG })

const isOutage = (error: AddressNotFound | NotListed | CollectorUnavailable | LocatorUnavailable): boolean =>
  Match.valueTags(error, {
    AddressNotFound: () => false,
    NotListed: () => false,
    CollectorUnavailable: ({ transient }) => transient,
    LocatorUnavailable: ({ transient }) => transient
  })

/**
 * How a lookup that failed is recorded (`CallEvents`): an answer ("not found",
 * "not listed") is a `miss`; an unavailable collector or locator is a `fail`,
 * transient or not, with its reason (the enum alone, never its detail or issue).
 */
const failedAs = (error: AddressNotFound | NotListed | CollectorUnavailable | LocatorUnavailable): Ended =>
  Match.valueTags(error, {
    AddressNotFound: (): Ended => ({ outcome: "miss" }),
    NotListed: (): Ended => ({ outcome: "miss" }),
    CollectorUnavailable: ({ reason }): Ended => ({ outcome: "fail", reason }),
    LocatorUnavailable: ({ reason }): Ended => ({ outcome: "fail", reason })
  })

/** No caching: every question goes to the collector. */
export const layerNone: Layer.Layer<ResponseCache> = Layer.succeed(
  ResponseCache,
  ResponseCache.of({ wrap: (c) => c, wrapLocator: (l) => l })
)

/** A sealed cache over the `KeyValueStore` below it. */
export const layer = (
  options: Partial<Options> & { readonly secret: Redacted.Redacted<SealedStore.CacheSecret> }
): Layer.Layer<ResponseCache, never, KeyValueStore> =>
  Layer.effect(ResponseCache, make(options)).pipe(
    Layer.provide(Layer.mergeAll(Mac.layerWebCrypto, Aead.layerWebCrypto)),
    Layer.provide(SecureRandom.layerWebCrypto)
  )
