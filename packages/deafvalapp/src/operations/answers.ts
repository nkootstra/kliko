/**
 * DeAfvalApp's answers for a unit, each asked once for a moment. Internal to
 * the SDK.
 *
 * A lookup of a unit with a letter or addition asks for its calendar (see
 * `findAddresses.ts`), and the calendar that follows asks for the same URL
 * again (see `calendar.ts`). Every calendar answer is kept for
 * 30 seconds (`Upstream.keepAnswers`); for a unit the lookup's answer is kept too, and the
 * calendar reads the one the lookup has just read instead of asking DeAfvalApp twice.
 * An address without a letter or addition is not asked about in the lookup.
 *
 * Only answers are kept (the listed days, an empty one included), in this
 * Worker's memory, never in a store, and never logged. A failure is never
 * kept: the next question asks DeAfvalApp again.
 */
import { Upstream } from "@kliko/core"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import type { UpstreamError } from "../errors.ts"
import type { Entry } from "../schemas/Wire.ts"
import { type Key, scheduleParams } from "./findAddresses.ts"
import type { Requester } from "./request.ts"

/** Answers kept at once. One question needs one. */
export const CAPACITY = 32

/** One address as a cache key: equal when the postcode, number, letter and addition are. Holds the address: never logged. */
class AnswerKey extends Data.Class<Key> {}

export interface Answers {
  /** The address's listed days: the answer read in the last 30 seconds (`Upstream.ANSWER_TTL`), or asked now. */
  readonly get: (key: Key) => Effect.Effect<ReadonlyArray<Entry>, UpstreamError>
  /** Keeps an answer read elsewhere (the lookup's), for the calendar that follows. */
  readonly keep: (key: Key, listed: ReadonlyArray<Entry>) => Effect.Effect<void>
}

const keyOf = (key: Key) =>
  new AnswerKey({ postCode: key.postCode, houseNumber: key.houseNumber, houseLetter: key.houseLetter, addition: key.addition })

/** Builds the answer reader once per layer, over the requester (`Upstream.keepAnswers`). */
export const makeAnswers = (request: Requester): Effect.Effect<Answers> =>
  Effect.map(
    Upstream.keepAnswers((k: AnswerKey) => request("calendar", scheduleParams(k)), { capacity: CAPACITY }),
    (answers): Answers => ({
      get: (key) => answers.get(keyOf(key)),
      keep: (key, listed) => answers.keep(keyOf(key), listed)
    })
  )
