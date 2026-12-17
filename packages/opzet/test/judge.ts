/**
 * How the live test judges next year's calendar in a served municipality, apart from the network so
 * it can be tested offline (`judge.test.ts`).
 *
 * A home without kerbside pickups (flats on shared containers) says nothing about next year's
 * calendar, so a sample whose every home is one cannot judge it: in Beverwijk about six in ten
 * sampled addresses are such homes, and a nightly sample of six was all of them on 17 December 2026
 * (issue #130). Such a sample earns one recheck, the same fresh draw the 1-in-30 deployments use
 * (`LiveSample.recheckSample`). A recheck is judged by the deployment's usual rule and is never
 * rechecked: if it finds no home with a calendar either, it fails.
 */
import { LiveSample } from "@kliko/pdok/testing"

export interface Counts {
  /** Addresses asked for (`KLIKO_LIVE_SAMPLES`, or the recheck's draws). */
  readonly asked: number
  readonly nextYear: number
  readonly thisYearOnly: number
}

export type Judgement = "pass" | "recheck" | "fail" | "tooFew" | "noHomes"

/**
 * - `noHomes`: no sampled home had a calendar, and the sample cannot be rechecked (a recheck, or a
 *   first sample of 30 or more asked for).
 * - Otherwise the deployment's rule: with the owner's 1 in 30 (`tolerates`), `LiveSample.nextYearVerdict`;
 *   without it, every home with a calendar has next year's pickups.
 */
export const judge = (counts: Counts, stage: "first" | "recheck", tolerates: boolean): Judgement => {
  const homes = counts.nextYear + counts.thisYearOnly
  if (homes === 0) return stage === "first" && counts.asked < LiveSample.RECHECK_HOMES ? "recheck" : "noHomes"
  if (tolerates) return LiveSample.nextYearVerdict(counts, stage)
  return counts.thisYearOnly === 0 ? "pass" : "fail"
}

/** The failure message for a judgement that is not `pass`; never an address. */
export const judgementMessage = (judgement: Judgement, tolerates: boolean): string =>
  judgement === "noHomes"
    ? "noHomes: no sampled home here had a calendar, so next year's pickups could not be judged"
    : tolerates && judgement !== "recheck"
    ? LiveSample.verdictMessage(judgement)
    : `${judgement}: every address with a schedule has next year's pickups`
