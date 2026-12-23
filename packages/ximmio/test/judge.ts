/**
 * How the live test judges "random addresses here resolve at this tenant with next year's pickups",
 * apart from the network so it can be tested offline (`judge.test.ts`).
 *
 * The owner's decision (18 December 2026): a home without kerbside bins (flats on shared containers,
 * whose only entry is the Christmas-tree round) says nothing about next year's calendar, and in
 * Haarlemmermeer about half the homes are such homes, so a nightly sample of six can hold none with
 * bins (scheduled run 50268129770: 6 tried, 5 without a schedule, 1 not found). A first sample with
 * no home that has next year's pickups therefore earns one recheck, the same fresh draw the other
 * platforms use (`LiveSample.recheckSample`), judged on the recheck alone; it fails only if no home
 * there has next year's pickups either. A recheck is never rechecked, and a first sample of 30 or
 * more asked for (a proof run) gets no recheck. Every other rule still fails at once, on the first
 * sample and on the recheck: a home with pickups this year but none next year fails here, as before.
 */
import { LiveSample } from "@kliko/pdok/testing"
import * as Effect from "effect/Effect"

export interface Counts {
  /** Addresses asked for (`KLIKO_LIVE_SAMPLES`, or the recheck's draws). */
  readonly asked: number
  readonly nextYear: number
  readonly thisYearOnly: number
}

/**
 * - `pass`: a home has next year's pickups and none has this year only.
 * - `fail`: a home has pickups this year but none next year (never rechecked).
 * - `recheck`: no home has next year's pickups in a nightly sample (fewer than 30 asked for).
 * - `noHomes`: no home has next year's pickups, and the sample cannot be rechecked (a recheck, or a
 *   first sample of 30 or more asked for).
 */
export type Judgement = "pass" | "fail" | "recheck" | "noHomes"

export const judge = (counts: Counts, stage: "first" | "recheck"): Judgement => {
  if (counts.thisYearOnly > 0) return "fail"
  if (counts.nextYear > 0) return "pass"
  return stage === "first" && counts.asked < LiveSample.RECHECK_HOMES ? "recheck" : "noHomes"
}

/**
 * The whole judgement: the first sample's, or, when it earns one, the recheck's. `draw` samples that
 * many fresh addresses; `checkRecheck` applies the strict rules to the recheck's tally before it is
 * judged (they fail at once there too).
 */
export const judgeWithRecheck = <T extends LiveSample.Tally<T>, E, R>(options: {
  readonly asked: number
  readonly first: T
  readonly draw: (samples: number) => Effect.Effect<T, E, R>
  readonly checkRecheck: (recheck: T) => void
}): Effect.Effect<Judgement, E, R> => {
  const first = judge({ asked: options.asked, ...options.first }, "first")
  if (first !== "recheck") return Effect.succeed(first)
  return Effect.map(LiveSample.recheckSample(options.draw), (recheck) => {
    options.checkRecheck(recheck)
    return judge({ asked: LiveSample.RECHECK_DRAWS, ...recheck }, "recheck")
  })
}

/** The failure message for a judgement that is not `pass`; never an address. */
export const judgementMessage = (judgement: Judgement): string =>
  judgement === "fail"
    ? "fail: every address with a schedule has next year's pickups"
    : judgement === "noHomes"
    ? "noHomes: random addresses here resolve at this tenant with next year's pickups (none did, rechecked at 30 homes when the first sample was smaller)"
    : `${judgement}: random addresses here resolve at this tenant with next year's pickups`
