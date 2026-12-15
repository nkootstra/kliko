/**
 * The counts behind the live test's GAD watch, pure so they are unit-tested
 * apart from GAD (`watches.test.ts`). Counts in, counts out: never an address.
 */
import type { PlainDate } from "@kliko/core"
import type { PublicationWatch } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"

/** The tally of one GAD sample, as the live test's `sample` counts it. */
export interface GadTally {
  readonly tried: number
  readonly nextYear: number
  readonly thisYearOnly: number
  readonly noSchedule: number
  readonly missedPlain: number
  readonly missedSuffix: number
  readonly elsewhere: number
  readonly failed: ReadonlyArray<string>
  readonly differentDays: ReadonlyArray<string>
}

/** From this day a home GAD knows with no pickups left is judged: on 30 and 31 December its last pickup can be behind it. */
export const gadTurn = (missingYear: number): string => `${missingYear - 1}-12-24`

/**
 * Published: a home with a regular pickup past the bar (in December, after January of the missing year; from
 * then on, two weeks ahead). Not yet: a home with this year only, and from {@link gadTurn} a home GAD knows
 * with no pickups left. A failed lookup or a day Kliko shows differently is a failure, never "not yet".
 */
export const gadCounts = (tally: GadTally, today: PlainDate.PlainDate, missingYear: number): PublicationWatch.Counts => {
  const turned = today >= gadTurn(missingYear)
  return {
    asked: tally.tried,
    published: tally.nextYear,
    notYet: tally.thisYearOnly + (turned ? tally.noSchedule : 0),
    unjudged: (turned ? 0 : tally.noSchedule) + tally.missedPlain + tally.missedSuffix + tally.elsewhere,
    failed: [...tally.failed, ...Arr.map(tally.differentDays, () => "differentDays")]
  }
}
