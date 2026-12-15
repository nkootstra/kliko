/**
 * Rd4's calendar years, each asked once for a moment. Internal to the SDK.
 *
 * Rd4 has no address endpoint: a lookup asks for the current year's calendar
 * (see `findAddresses.ts`), and the calendar that follows it asks for that
 * same year again (see `calendar.ts`). So an answer is kept for
 * 30 seconds (`Upstream.keepAnswers`), and the calendar reads the year the lookup has just
 * read instead of asking Rd4 twice for the same URL. Rd4 allows 60 requests a
 * minute.
 *
 * Only answers are kept (a calendar, or one of Rd4's two refusals), in this
 * Worker's memory, never in a store, and never logged. A failure is never
 * kept: the next question asks Rd4 again.
 */
import { Upstream } from "@kliko/core"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import type { UpstreamError } from "../errors.ts"
import { calendarParams, type Key } from "./findAddresses.ts"
import type { Answer, Requester } from "./request.ts"

/** Answers kept at once. One question needs two or three (a year each). */
export const CAPACITY = 64

/** One address's calendar year: equal when the address and the year are. Holds the address: never logged. */
class YearKey extends Data.Class<{
  readonly postCode: string
  readonly houseNumber: string
  readonly extension: string
  readonly year: number
}> {}

export interface Years {
  /** The year's answer: the one read in the last 30 seconds (`Upstream.ANSWER_TTL`), or asked now. */
  readonly get: (key: Key, year: number) => Effect.Effect<Answer, UpstreamError>
  /** Keeps an answer read elsewhere (the lookup's), for the calendar that follows. */
  readonly keep: (key: Key, year: number, answer: Answer) => Effect.Effect<void>
}

const keyOf = (key: Key, year: number) =>
  new YearKey({ postCode: key.postCode, houseNumber: key.houseNumber, extension: key.extension, year })

/** Builds the year reader once per layer, over the requester (`Upstream.keepAnswers`). */
export const makeYears = (request: Requester) =>
  Effect.map(
    Upstream.keepAnswers((k: YearKey) => request("calendar", "/waste-calendar", calendarParams(k, k.year)), { capacity: CAPACITY }),
    (answers): Years => ({
      get: (key, year) => answers.get(keyOf(key, year)),
      keep: (key, year, answer) => answers.keep(keyOf(key, year), answer)
    })
  )
