/**
 * The judgement behind the live test's Drimmelen watch, pure so it is
 * unit-tested apart from Straatbeeld (`watches.test.ts`). Never an address.
 *
 * The watch reuses the live test's own sample (every home is asked anyway,
 * through the full stack and the oracle), so it costs no extra requests: a
 * home with pickups after January 2027 and the usual reach is published; a home with this
 * year only is not yet, and so is one whose published year has run out (Kliko
 * answers "not published yet" and Straatbeeld lists no day from today either,
 * between the last day of the year and the next year's activation); a home
 * with nothing to judge (not found, no bin, elsewhere, a unit answered
 * differently, shown or withheld) is unjudged. Failed lookups count as
 * failures, by their fixed outcome text.
 */
import { PublicationWatch } from "@kliko/pdok/testing"

/** The usual reach drops to two weeks on 1 January. A January-only calendar still cannot prove publication. */
export const drimmelenReach = (reach: string): string => reach < "2027-01-31" ? "2027-01-31" : reach

/** Kliko's fixed wording (`Client.toUnavailable`) when the year Straatbeeld published has run out. */
export const NOT_PUBLISHED = "no day from today is published yet"

/**
 * One home Kliko answers "not published yet": run out when Straatbeeld itself answers for the home and lists no
 * day from today either (between the last day of a year and the next year's activation, every home of the
 * municipality is like this). Anything else is a failure, by fixed wording: Straatbeeld listing days Kliko does not
 * show, or Straatbeeld not answering for the home at all (`null`, its 422).
 */
export const ranOut = (site: ReadonlyArray<string> | null): "runOut" | `failed:${string}` =>
  site === null
    ? "failed:oracle Straatbeeld has no calendar for an address Kliko says is not published"
    : site.length > 0
    ? "failed:oracle Kliko says not published, but Straatbeeld lists days from today"
    : "runOut"

/** What the watch needs from a live sample's counts. */
export interface Sampled {
  readonly tried: number
  readonly nextYear: number
  readonly thisYearOnly: number
  readonly runOut: number
  readonly failed: ReadonlyArray<string>
}

/** The sample's counts as a publication watch's. */
export const drimmelen = (tally: Sampled): PublicationWatch.Counts => ({
  asked: tally.tried,
  published: tally.nextYear,
  notYet: tally.thisYearOnly + tally.runOut,
  unjudged: tally.tried - tally.nextYear - tally.thisYearOnly - tally.runOut - tally.failed.length,
  failed: tally.failed
})
