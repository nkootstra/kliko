/**
 * Pre-caching (`KLIKO_PRECACHE`, off by default): calendars asked about often
 * are read again before they expire, so the question that comes next does not
 * wait for the collector. Three parts, one switch:
 *
 * - **Fresh for longer.** A calendar is believed for 24 hours
 *   ({@link SCHEDULE_FRESH}), not 12, so a home asked about once a day is
 *   answered from the cache. The price: a day a collector moves at short
 *   notice shows up to 24 hours late (the owner's decision of 24 December
 *   2026).
 * - **On use.** A calendar answered from the cache that is older than
 *   {@link REFRESH_AFTER} is answered as it is, still fresh, and read again
 *   after the answer (`ResponseCache`'s `refreshAfter`). Nothing new is
 *   stored: no list of addresses, no count, no time of asking. One isolate
 *   remembers in memory which calendars it has just begun to refresh, so as
 *   not to ask twice within five minutes; it is never stored or logged.
 * - **On a schedule.** Every three hours ({@link CRON}) the Worker asks its
 *   own calendar about the owner's default address, which it already has as a
 *   setting. A calendar past {@link REFRESH_AFTER} is then read again, at 9
 *   hours old at most, long before it expires. Without a
 *   default address there is no schedule.
 *
 * Which other addresses are asked about, and how often, is never stored:
 * to refresh them on a schedule Kliko would have to keep them readable.
 */
import { type Address, Calendar, PlainDate, ResponseCache } from "@kliko/core"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"

/** How long a calendar is fresh with pre-caching on; without it, `ResponseCache`'s own 12 hours. */
export const SCHEDULE_FRESH: Duration.Duration = Duration.hours(24)

/** A calendar older than this is read again after it is used. */
export const REFRESH_AFTER: Duration.Duration = Duration.hours(6)

/** What pre-caching changes in the cache (`ResponseCache.Options`). */
export const cacheOptions = { scheduleFresh: SCHEDULE_FRESH, refreshAfter: REFRESH_AFTER }

/** Every three hours (UTC), off the full hour, when most scheduled jobs run. */
export const CRON = "17 */3 * * *"

/**
 * Asks the calendar about `input` as a tool does, so whatever is missing or
 * getting old is read. Never fails: an outage is logged by its kind alone, and
 * the next run asks again.
 */
export const keepWarm: (input: Address.AddressInput) => Effect.Effect<void, never, Calendar.Calendar> = Effect.fn("Precache.keepWarm")(
  function*(input: Address.AddressInput) {
    const calendar = yield* Calendar.Calendar
    const at = yield* calendar.resolve(input)
    const today = yield* PlainDate.today()
    yield* calendar.answer(at, { from: today, to: PlainDate.addDays(today, Calendar.MAX_RANGE_DAYS) })
  },
  ResponseCache.perRequest,
  Effect.catch((error) => Effect.logWarning("pre-cache: the default address could not be read").pipe(Effect.annotateLogs({ reason: error._tag })))
)
