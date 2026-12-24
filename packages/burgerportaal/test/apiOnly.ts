/**
 * Units the data API lists and the portal does not (the oracle's `no unit list`): Kliko answers them from the data
 * API, the portal opens nothing to compare. The owner accepted them on 17 December 2026 (VERIFICATION.md, "Turning it
 * on"); the nightly counts them as `apiOnly` and allows at most 1 in 30 of each collector's homes that night, summed
 * over all its tests (a night under 30 homes one).
 */
import type { UnknownReason } from "./oracle.ts"

/** At most 1 in {@link API_ONLY_RATE} of a collector's homes in a night may be known to the data API only. */
export const API_ONLY_RATE = 30

/** The oracle's reason that marks a home only the data API knows: the bare number's form lists no unit to choose. */
export const isApiOnly = (unknownBecause: UnknownReason | undefined): boolean => unknownBecause === "no unit list"

/**
 * What Kliko answered for the home: its days, no days ("cannot read this calendar"), or an error (a lookup that
 * failed, a transient upstream failure included).
 */
export type KlikoAnswer = "days" | "noDays" | "error"

/**
 * Whether a home the portal does not know counts as `apiOnly`: only with the portal's `no unit list`, and only when
 * Kliko answered. An error is never counted, so a failing lookup still fails the run.
 */
export const countsAsApiOnly = (unknownBecause: UnknownReason | undefined, answer: KlikoAnswer): boolean =>
  isApiOnly(unknownBecause) && answer !== "error"

/** At most `count` in `homes` is 1 in `n`: a run under `n` homes may have one. */
export const withinOneIn = (count: number, homes: number, n: number): boolean => count * n <= Math.max(homes, n)

/** One test's count: whose homes, how many were tried, and how many of those only the data API knows. */
export interface Run {
  readonly collector: string
  readonly tried: number
  readonly apiOnly: number
}

/**
 * The homes a sample judged: those it tried, less the ones that failed (a stopped home included, `refusal.ts`) and the
 * ones that answered only on their second try (`flaky`), which no outcome counts. A night-wide bound counts these
 * only: 2 homes known to the data API only among 10 judged and 190 stopped is 2 of 10, never 2 of 200.
 */
export const judgedHomes = (tally: { readonly tried: number; readonly failed: ReadonlyArray<string>; readonly flaky: ReadonlyArray<string> }): number =>
  tally.tried - tally.failed.length - tally.flaky.length

/** Per collector, the night's sums over all its tests: tried and `apiOnly`, in the order the collectors first ran. */
export const perCollector = (runs: ReadonlyArray<Run>): ReadonlyArray<Run> =>
  runs.reduce<ReadonlyArray<Run>>((sums, run) =>
    sums.some((s) => s.collector === run.collector)
      ? sums.map((s) => s.collector === run.collector ? { ...s, tried: s.tried + run.tried, apiOnly: s.apiOnly + run.apiOnly } : s)
      : [...sums, run], [])

/** Whether a collector's night stays within the bound: its summed `apiOnly` at most 1 in 30 of its summed homes. */
export const nightWithinBound = (sum: Run): boolean => withinOneIn(sum.apiOnly, sum.tried, API_ONLY_RATE)
