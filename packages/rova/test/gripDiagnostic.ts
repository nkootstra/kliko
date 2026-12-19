/**
 * A diagnostic for the live test, approved on 19 December 2026: when ROVA's GRIP endpoint refuses a home (the
 * SDK's `addressGone` on `grip:`, whether or not ROVA's address endpoint still knows it), read that home's calendar for the year the
 * next-year rule judges, once, and count whether ROVA has published any day for it. It tells "a home ROVA knows but
 * has not published" from "a published home GRIP refuses" (see VERIFICATION.md, "GRIP refusing homes ROVA knows").
 *
 * It never changes a verdict: the home's lookup fails exactly as before, with the same error (a home refused once
 * and answered on the retry is still `flaky:`, and still counted here). At most one request
 * per refused home, the test's retry included (`Slot`). Only the count is kept: never the answer, the address or an
 * upstream id.
 */
import { type CollectorUnavailable, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"

/** What the refused home's calendar held: days, none, or an answer that could not be counted. */
export type CalendarSeen = "published" | "unpublished" | "unread"

/** A calendar answer, counted: a 200 with a JSON list is published when the list holds anything. */
export const calendarSeen = (status: number, body: unknown): CalendarSeen =>
  status !== 200 || !Array.isArray(body) ? "unread" : body.length > 0 ? "published" : "unpublished"

/** The year the next-year rule judges: next year in December, this year otherwise. */
export const diagnosticYear = (today: PlainDate.PlainDate): number => {
  const { month, year } = PlainDate.toParts(today)
  return month === 12 ? year + 1 : year
}

/** A home GRIP refused: the SDK's `addressGone`, from the GRIP request. */
export const isGripRefusal = (error: CollectorUnavailable): boolean =>
  error.reason === "addressGone" && error.detail.startsWith("grip:")

/** One sampled home's diagnostic: filled at most once, across the test's retry of the home. */
export interface Slot {
  seen: CalendarSeen | undefined
}
export const slot = (): Slot => ({ seen: undefined })

/**
 * Runs `probe` for a refused home unless the slot is filled, fills it, then fails with `error` unchanged. A probe
 * that fails or dies is "unread": the diagnostic can never turn the failure into anything else.
 */
export const recordThenFail = <E, R>(error: E, home: Slot, probe: Effect.Effect<CalendarSeen, unknown, R>): Effect.Effect<never, E, R> =>
  Effect.gen(function*() {
    if (home.seen === undefined) {
      home.seen = yield* probe.pipe(Effect.catchCause(() => Effect.succeed<CalendarSeen>("unread")))
    }
    return yield* Effect.fail(error)
  })

/** The counts for the report line. */
export const tally = (homes: ReadonlyArray<Slot>) => {
  const seen = Arr.flatMap(homes, (h) => (h.seen === undefined ? [] : [h.seen]))
  return {
    published: Arr.filter(seen, (s) => s === "published").length,
    unpublished: Arr.filter(seen, (s) => s === "unpublished").length,
    unread: Arr.filter(seen, (s) => s === "unread").length
  }
}
