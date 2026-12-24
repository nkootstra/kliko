/**
 * Pre-caching (`KLIKO_PRECACHE`, off unless set to `on`): a calendar answered
 * from the cache while it is getting old is read again after the answer has
 * been sent, so the next question about that home does not wait for the
 * collector.
 *
 * - Freshness does not change: a calendar is believed for 12 hours, on or
 *   off (`ResponseCache`'s `scheduleFresh`). A collection moved at short
 *   notice shows up as late as it does today, and sooner for a home asked
 *   about often (its calendar is at most about {@link REFRESH_AFTER} old when
 *   it is read again).
 * - Only a calendar that was asked about is read again, by the question that
 *   asked: nothing new is stored, no list or count of addresses, no schedule.
 *   One isolate remembers in memory which calendars it has just begun to read
 *   again (`ResponseCache.REFRESH_PAUSE`); never stored or logged.
 * - The read runs under the request's `waitUntil` (the Worker's `defer`), after
 *   the answer. A read that fails changes nothing.
 */
import type { ResponseCache } from "@kliko/core"
import * as Duration from "effect/Duration"

/** A calendar answered from the cache that is older than this is read again after the answer. */
export const REFRESH_AFTER: Duration.Duration = Duration.hours(6)

/** What pre-caching changes in the cache: on, only `refreshAfter`; off, nothing (the cache's own defaults). */
export const cacheOptions = (on: boolean): Partial<ResponseCache.Options> => on ? { refreshAfter: REFRESH_AFTER } : {}
