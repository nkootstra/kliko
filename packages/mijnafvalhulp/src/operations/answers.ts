/**
 * Calendars, each read once for a moment. Internal to the SDK.
 *
 * A lookup has to fill in Afvalhulp's form and read the calendar page to
 * confirm the address (see `findAddresses.ts`), and the calendar that follows
 * would fill in the same form for the same page again. So the lookup keeps
 * what it read for 30 seconds (`Upstream.keepAnswers`), and the calendar reads
 * that instead of a second session: three requests to Afvalhulp, not six.
 *
 * Only the decoded calendar is kept: the municipality and the listed
 * collections (`Calendar`), under the postcode, number and suffix. Never the
 * session cookie, the form's token, the page, its heading or the calendar
 * file's URL. It stays in this Worker's memory, never in a store, and is never
 * logged. A failure is never kept, nor a refusal, nor a page that is not a
 * calendar page or whose snapshot does not read: the calendar asks Afvalhulp
 * again, in its own session. A calendar read in its own session is kept the
 * same way, so the next calendar read for the address within 30 seconds reads
 * it too.
 *
 * The lookup always asks Afvalhulp itself; only the calendar reads what was
 * kept. Every lookup first drops what an earlier one kept for its address
 * (`forget`), so a lookup that fails, or whose page does not read, never
 * leaves an older calendar for the calendar read that follows.
 */
import { Upstream } from "@kliko/core"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import { type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import type { Key, Page } from "../schemas/Page.ts"
import { type Calendar, calendarOf } from "./calendar.ts"
import { enter, Outcome } from "./findAddresses.ts"
import type { Sessions } from "./session.ts"

/** Calendars kept at once. One question needs one. */
export const CAPACITY = 32

/** One address as a cache key: equal when the postcode, number and suffix are. Holds the address: never logged. */
class AnswerKey extends Data.Class<Key> {}

const keyOf = (key: Key) => new AnswerKey({ postCode: key.postCode, houseNumber: key.houseNumber, suffix: key.suffix })

export interface Answers {
  /** The address's calendar: the one read in the last 30 seconds (`Upstream.ANSWER_TTL`), or read now in a new session. */
  readonly get: (key: Key) => Effect.Effect<Calendar, UpstreamError>
  /** Keeps the calendar on a page the lookup confirmed, for the calendar read that follows; a page that does not read is not kept. */
  readonly keep: (key: Key, page: Page) => Effect.Effect<void>
  /** Drops the calendar kept for the address, if any: a new lookup of it starts with this. */
  readonly forget: (key: Key) => Effect.Effect<void>
}

/**
 * The calendar of an address found before, in a new session. An address Afvalhulp no longer knows, or whose postcode
 * it no longer serves, is not "no pickups": the calendar can't be read. Either refusal is about this address, not a
 * changed page: `addressGone`.
 */
const read = (sessions: Sessions) => (key: Key): Effect.Effect<Calendar, UpstreamError> =>
  Effect.flatMap(sessions, (session) => enter(session, key)).pipe(
    Effect.flatMap(Outcome.$match({
      Entered: ({ entered }) => calendarOf(entered.page),
      Unknown: () => Effect.fail(new UpstreamDecodeError({ operation: "calendar", issue: "Afvalhulp no longer knows this address", reason: "addressGone" })),
      NotServed: () =>
        Effect.fail(new UpstreamDecodeError({ operation: "calendar", issue: "Afvalhulp no longer serves this postcode", reason: "addressGone" }))
    }))
  )

/** Builds the calendar reader once per layer, over the session opener (`Upstream.keepAnswers`). */
export const makeAnswers = (sessions: Sessions): Effect.Effect<Answers> =>
  Effect.map(
    Upstream.keepAnswers((k: AnswerKey) => read(sessions)(k), { capacity: CAPACITY }),
    (answers): Answers => ({
      get: (key) => answers.get(keyOf(key)),
      keep: (key, page) =>
        calendarOf(page).pipe(
          Effect.flatMap((calendar) => answers.keep(keyOf(key), calendar)),
          // Not kept: the calendar reads the page again and reports what it cannot read.
          Effect.catchTag("UpstreamDecodeError", () => Effect.void)
        ),
      forget: (key) => answers.forget(keyOf(key))
    })
  )
