/**
 * Irado's answers, each asked once for a moment. Internal to the SDK.
 *
 * Irado has no address endpoint: a lookup asks for the address's pickups (see
 * `findAddresses.ts`), and the calendar that follows asks for the same URL
 * again (see `calendar.ts`). So an answer is kept for 30 seconds (`Upstream.keepAnswers`), and
 * the calendar reads the one the lookup has just read instead of asking Irado
 * twice.
 *
 * Only answers are kept (the pickups, or `{"valid":false}`), in this Worker's
 * memory, never in a store, and never logged. A failure is never kept: the
 * next question asks Irado again.
 */
import { Upstream } from "@kliko/core"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import type { UpstreamError } from "../errors.ts"
import type { Answer, Key, Requester } from "./request.ts"

/** Answers kept at once. One question needs one. */
export const CAPACITY = 32

/** One address as a cache key: equal when the postcode, number and extension are. Holds the address: never logged. */
class AnswerKey extends Data.Class<Key> {}

export interface Answers {
  /** The address's answer: the one read in the last 30 seconds (`Upstream.ANSWER_TTL`), or asked now. */
  readonly get: (key: Key) => Effect.Effect<Answer, UpstreamError>
  /** Keeps an answer read elsewhere (the lookup's), for the calendar that follows. */
  readonly keep: (key: Key, answer: Answer) => Effect.Effect<void>
}

const keyOf = (key: Key) => new AnswerKey({ postCode: key.postCode, houseNumber: key.houseNumber, extension: key.extension })

/** Builds the answer reader once per layer, over the requester (`Upstream.keepAnswers`). */
export const makeAnswers = (request: Requester) =>
  Effect.map(
    Upstream.keepAnswers((k: AnswerKey) => request("calendar", k), { capacity: CAPACITY }),
    (answers): Answers => ({
      get: (key) => answers.get(keyOf(key)),
      keep: (key, answer) => answers.keep(keyOf(key), answer)
    })
  )
