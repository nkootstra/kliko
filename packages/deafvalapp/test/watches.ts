/**
 * The judgement behind the live test's Maashorst watch, pure so it is
 * unit-tested apart from DeAfvalApp (`watches.test.ts`). Never an address.
 */
import type { PublicationWatch } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"

/**
 * Maashorst, from the days DeAfvalApp lists for a home (`dd-mm-yyyy`): published once it lists a December day
 * of the missing year (published to its end, as the SDK reads it; a run-over day in January is not). An empty
 * answer is DeAfvalApp's "unknown address" too, so only a home with days is judged. DeAfvalApp lists a home's
 * past days as well (15 December 2026: about 150 of its 2026 days), so homes stay judged after the year turns
 * while it keeps the old year. If it drops them with no new year in sight, the watch cannot judge: a person
 * looks at it, rather than read a silent Maashorst as "not yet".
 */
export const maashorst = (days: ReadonlyArray<string>, missingYear: number): PublicationWatch.Judgement =>
  Arr.some(days, (d) => d.slice(3) === `12-${missingYear}`) ? "published" : days.length > 0 ? "notYet" : "unjudged"
