/**
 * A portal's answers, each asked once for a moment. Internal to the SDK.
 *
 * Kliko Groep has no address endpoint: a lookup asks for the address's
 * calendar (see `findAddresses.ts`), and the calendar that follows asks for
 * the same URL again (see `calendar.ts`). So an answer is kept for 30 seconds
 * (`Upstream.keepAnswers`), and the calendar reads the one the lookup has just
 * read instead of asking twice.
 *
 * Only answers are kept (the calendar, or "unknown"), in this Worker's memory,
 * never in a store, and never logged. A failure is never kept: the next
 * question asks again.
 */
import { Upstream } from "@kliko/core"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import type { UpstreamError } from "../errors.ts"
import type { Portal } from "../Registry.ts"
import type { Answer, Key, Requester } from "./request.ts"

type ClientId = Portal["clientId"]

/** Answers kept at once. One question needs one. */
export const CAPACITY = 32

/** One address at one portal as a cache key: equal when the client id, postcode and number are. Holds the address: never logged. */
class AnswerKey extends Data.Class<Key & { readonly clientId: ClientId }> {}

export interface Answers {
  /** The address's answer at a portal: the one read in the last 30 seconds (`Upstream.ANSWER_TTL`), or asked now. */
  readonly get: (clientId: ClientId, key: Key) => Effect.Effect<Answer, UpstreamError>
  /** Keeps an answer read elsewhere (the lookup's), for the calendar that follows. */
  readonly keep: (clientId: ClientId, key: Key, answer: Answer) => Effect.Effect<void>
}

const keyOf = (clientId: ClientId, key: Key) => new AnswerKey({ clientId, postCode: key.postCode, houseNumber: key.houseNumber })

/** Builds the answer reader over every portal's requester (`Upstream.keepAnswers`), once per layer. */
export const makeAnswers = (requesters: { readonly [Id in ClientId]: Requester }): Effect.Effect<Answers> =>
  Effect.map(
    Upstream.keepAnswers((k: AnswerKey) => requesters[k.clientId]("calendar", k), { capacity: CAPACITY }),
    (answers): Answers => ({
      get: (clientId, key) => answers.get(keyOf(clientId, key)),
      keep: (clientId, key, answer) => answers.keep(keyOf(clientId, key), answer)
    })
  )
