/**
 * Result pages, each asked once for a moment. Internal to the SDK.
 *
 * A lookup reads the address's result page (see `findAddresses.ts`), and the
 * calendar that follows it reads the same page again for the years it links
 * (see `calendar.ts`). So a page's answer is kept for 30 seconds
 * (`Upstream.keepAnswers`), and the calendar reads the one the lookup has just
 * read instead of asking the municipality's site twice for the same URL.
 *
 * Only answers are kept (known, with the linked years, or unknown), in this
 * Worker's memory, never in a store, and never logged. A failure is never
 * kept: the next question asks the site again. One store per site of the
 * registry; a site outside it (none in production) is asked each time.
 */
import { Upstream } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import type { UpstreamError } from "../errors.ts"
import type { Sitebox } from "../Registry.ts"
import type { Key } from "../schemas/Page.ts"
import type { PageAnswer, Requester } from "./request.ts"

/** Answers kept at once per site. One question needs one. */
export const CAPACITY = 32

/** One address as a cache key: equal when the postcode, number, letter and addition are. Holds the address: never logged. */
class PageKey extends Data.Class<Key> {}

export interface Pages {
  /** The address's result page: the one read in the last 30 seconds (`Upstream.ANSWER_TTL`), or asked now. */
  readonly get: (source: Sitebox, operation: string, key: Key) => Effect.Effect<PageAnswer, UpstreamError>
  /** Asks for the result page now, and keeps its answer for the calendar that follows. */
  readonly fresh: (source: Sitebox, operation: string, key: Key) => Effect.Effect<PageAnswer, UpstreamError>
}

const keyOf = (key: Key) =>
  new PageKey({ postCode: key.postCode, houseNumber: key.houseNumber, houseLetter: key.houseLetter, addition: key.addition })

/** Builds the page reader once per layer, one store per site in `sources` (by host), over each site's requester. */
export const makePages = (sources: ReadonlyArray<Sitebox>, requester: (source: Sitebox) => Requester) =>
  Effect.map(
    Effect.forEach(Arr.dedupeWith(sources, (a, b) => a.host === b.host), (source) =>
      Effect.map(
        Upstream.keepAnswers((k: PageKey) => requester(source).page("calendar", k), { capacity: CAPACITY }),
        (kept) => [source.host, kept] as const
      )),
    (stores): Pages => {
      const byHost = Record.fromEntries(stores)
      const storeOf = (source: Sitebox) => Record.get(byHost, source.host)
      return {
        get: (source, operation, key) =>
          Option.match(storeOf(source), {
            onNone: () => requester(source).page(operation, key),
            onSome: (kept) => kept.get(keyOf(key))
          }),
        fresh: (source, operation, key) =>
          Effect.tap(requester(source).page(operation, key), (answer) =>
            Option.match(storeOf(source), {
              onNone: () => Effect.void,
              onSome: (kept) => kept.keep(keyOf(key), answer)
            }))
      }
    }
  )
