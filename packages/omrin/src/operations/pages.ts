/**
 * The calendar pages Omrin has just shown, each kept for a moment. Internal
 * to the SDK.
 *
 * Finding an address reads its calendar page (see `findAddresses.ts`), and the
 * calendar that follows needs the same page. So a read page is kept for 30
 * seconds (`Upstream.keepAnswers`), and `schedules` reads that one instead of
 * filling in Omrin's form a second time: four requests for a new address, not
 * eight (the owner's decision of 24 December 2026, see `VERIFICATION.md`).
 *
 * What is kept is the decoded lookup and calendar, in this Worker's memory,
 * never in a store and never logged: no cookie, token or page. Only a known
 * address's calendar is kept. An address Omrin does not know, its
 * unknown-address page and a failure are not: the next question asks again.
 */
import { PlainDate, Upstream } from "@kliko/core"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import { type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import { enter, type Entered, type Key } from "./findAddresses.ts"
import type { Sessions } from "./session.ts"

/** Pages kept at once. One question needs one. */
export const CAPACITY = 32

/**
 * One address as a cache key: equal when all four parts are, and the year in Amsterdam, so a page read before New
 * Year's midnight never answers a question after it (as `ResponseCache` does for a window). Holds the address: never
 * logged.
 */
class PageKey extends Data.Class<Key & { readonly year: number }> {}

const pageKey = (key: Key) =>
  Effect.map(PlainDate.today(), (today) =>
    new PageKey({
      postCode: key.postCode,
      houseNumber: key.houseNumber,
      letter: key.letter,
      addition: key.addition,
      year: PlainDate.toParts(today).year
    }))

export interface Pages {
  /** The address's calendar: the one read in the last 30 seconds (`Upstream.ANSWER_TTL`), or read now in a session of its own. */
  readonly get: (key: Key) => Effect.Effect<Entered, UpstreamError>
  /** Keeps the calendar the lookup has just read, for the question that follows. */
  readonly keep: (key: Key, entered: Entered) => Effect.Effect<void>
}

/** Builds the page reader once per layer. */
export const makePages = (sessions: Sessions): Effect.Effect<Pages> => {
  const read = (key: PageKey): Effect.Effect<Entered, UpstreamError> =>
    Effect.flatMap(
      Effect.flatMap(sessions, (session) => enter(session, key)),
      Option.match({
        // Found before, so a home Omrin no longer knows is not "no pickups": the calendar can't be read.
        onNone: () => Effect.fail(new UpstreamDecodeError({ operation: "result", issue: "Omrin no longer knows this address", reason: "addressGone" })),
        onSome: Effect.succeed
      })
    )
  return Effect.map(Upstream.keepAnswers(read, { capacity: CAPACITY }), (answers): Pages => ({
    get: (key) => Effect.flatMap(pageKey(key), answers.get),
    keep: (key, entered) => Effect.flatMap(pageKey(key), (k) => answers.keep(k, entered))
  }))
}
