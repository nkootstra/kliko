/**
 * The live test's judgement of units with a letter or addition, pure so it is unit-tested apart from Straatbeeld
 * (`units.test.ts`). Never an address.
 *
 * - **The oracle's `house_letter`** is built from what Drimmelen's own calendar page posts, not from the SDK's rule:
 *   the page takes the house number and at most one letter, and posts the letter in upper case. It has no field for
 *   an addition, so a unit with an addition only is asked as the page would ask it: as its bare number.
 * - **At least one unit shows its bare number's days** (`unitSameAsBare` > 0): a sample where Kliko shows no unit at
 *   all proves nothing about the rule.
 * - **Withheld units are bounded.** Kliko withholds a unit whose two Straatbeeld answers differ (`unitWithheld`). On
 *   24 December 2026 that was 1 unit in 30. More than {@link maxWithheld} of the units sampled fails with "look at it":
 *   at most 3 of 30 and 1 of 6. At a true rate of 1 in 30 that fails a passing municipality in about 1.7% of runs of
 *   30 units and 1.5% of runs of 6 (binomial).
 */

/** What Drimmelen's calendar page posts as `house_letter` for a unit: its letter in upper case, or nothing. */
export const pageLetter = (houseLetter: string): string => houseLetter.slice(0, 1).toUpperCase()

/** The most units of `tried` Kliko may withhold before the test asks for a look: one in ten, at least one. */
export const maxWithheld = (tried: number): number => Math.max(1, Math.ceil(tried / 10))

/** What the judgement needs from a units sample's counts. */
export interface UnitCounts {
  readonly tried: number
  readonly unitSameAsBare: number
  readonly unitWithheld: number
}

/** Why a units sample fails, in fixed words; empty when it passes. */
export const unitProblems = (counts: UnitCounts): ReadonlyArray<string> => [
  ...(counts.unitSameAsBare > 0 ? [] : ["no sampled unit shows its bare number's days (unitSameAsBare is 0)"]),
  ...(counts.unitWithheld <= maxWithheld(counts.tried)
    ? []
    : [`look at it: Kliko withheld ${counts.unitWithheld} of ${counts.tried} sampled units, more than ${maxWithheld(counts.tried)}`])
]
