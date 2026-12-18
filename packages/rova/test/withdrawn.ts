import { Municipality } from "@kliko/core"
import type { PublicationWatch } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Schema from "effect/Schema"
import type { Registry } from "../src/index.ts"
/**
 * Municipalities left out because ROVA's address API stopped answering for them while ROVA still lists them, with
 * ROVA's number (the owner's decision of 18 December 2026 for Oost Gelre). Each must be in `excluded`
 * (`registry.test.ts`). The watch asks ROVA about random homes there as if it served them, and fails with "due" once
 * one resolves again, so it is verified and served again, not forgotten. Counts only.
 */
export const WITHDRAWN: ReadonlyArray<Registry.RovaMunicipality> = [{ rovaId: 12, municipality: Municipality.make("1586", "Oost Gelre") }]

/**
 * ROVA's own refusal of an address outside its service area: `GET /api/address` answers `500` with JSON
 * `{"status": 500, "error": "adres_niet_in_werkgebied"}` (Oost Gelre, 18 December 2026). The SDK gives it the same
 * tag as any 500, `CollectorUnavailable` with detail "address: HTTP 500" (pinned in `http.test.ts`), so the watch
 * asks again, raw, and only this exact body counts as "still refused".
 */
export const isRefusal = (status: number, body: unknown): boolean =>
  status === 500 && Schema.is(Schema.Struct({ error: Schema.Literal("adres_niet_in_werkgebied") }))(body)

/** The SDK's detail for ROVA's refusal (and for any other 500): only then is the raw answer asked for. */
export const REFUSAL_DETAIL = "address: HTTP 500"

/** A home whose lookup failed with a 500 that is not ROVA's refusal: an outage, never "still refused". */
export class NotRovaRefusal extends Schema.TaggedError<NotRovaRefusal>()("NotRovaRefusal", {}) {}

/**
 * One home of a left-out municipality, as the watch judges it:
 * - found at ROVA again: `published` ("due");
 * - ROVA's own refusal, confirmed raw: `notYet` ("still refused");
 * - not found (a unit ROVA does not know): `unjudged`.
 * Anything else (a failed draw, an outage, another answer) fails the probe by its tag, so four of them are
 * "could not judge", never a pass (`PublicationWatch.verdict`).
 */
export type Seen = "found" | "refused" | "notFound"
export const judge = (seen: Seen): PublicationWatch.Judgement =>
  seen === "found" ? "published" : seen === "refused" ? "notYet" : "unjudged"

/** Each outcome's count, by name: the watch's judgements and its failures' tags (`SampleFailed`, `CollectorUnavailable`, ...). */
export const byTag = (counts: PublicationWatch.Counts): Record<string, number> => {
  const judged: Record<string, number> = { found: counts.published, refused: counts.notYet, notFound: counts.unjudged }
  return Arr.reduce(counts.failed, judged, (acc, tag) => ({ ...acc, [tag]: (acc[tag] ?? 0) + 1 }))
}
