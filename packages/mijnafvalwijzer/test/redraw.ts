/**
 * The live test's redraw where many homes have no kerbside schedule (`Redraw` in `@kliko/pdok/testing`, as Irado has
 * for Capelle aan den IJssel and Vlaardingen). If none of the night's homes has next year's days and none fails the
 * night, `sample` draws one more random home at a time until one has them, up to a cap of homes in all. It judges
 * every home it draws as it judges the night's own, and `strict` holds the whole night to every rule. Reaching the cap
 * leaves the night red. Pure, so `redraw.test.ts` tests it apart from the site. Never an address.
 *
 * Katwijk (0537): 54 of 84 random homes had next year's days in the 14 nightly runs before 27 December 2026 (29
 * without a schedule, 1 not found), and 14 of 30 at seed 2712271 on 27 December. That morning's 30 homes all had the
 * same days as the page. On 27 December the nightly 6 had none with days, and all 6 had the page's days. The nightly 6
 * miss about 1 night in 480 at the runs' share ((30/84)^6) and about 1 in 43 at the morning's ((16/30)^6). A cap of 12
 * homes in all misses about 1 night in 1,900 at the morning's share ((16/30)^12 ≈ 0.00053) and far less at the runs'.
 * Each extra home takes about 6 requests (PDOK's draw and lookups, the page, and the page read again): at most 6 homes
 * more, about 36 requests, on the few nights that need them.
 */
import { Redraw } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import type * as Effect from "effect/Effect"
import { KNOWN_UNMAPPED } from "./oracle.ts"
import * as Tynaarlo from "./tynaarlo.ts"

/** The most random homes per night, the night's sample included, where the redraw applies; nowhere else. */
export const CAP: Readonly<Record<string, number>> = { "0537": 12 }

/** Why the redraw stopped: a home with next year's days, the cap, or a home that fails the night. */
export type Stop = Redraw.Stop

/** One home as the redraw sees it: the live test's outcome, and whether the night still keeps every rule with it. */
export interface Home {
  readonly outcome: string
  readonly faithful: boolean
}

/**
 * Outcomes that call for another home: no kerbside schedule, or not found. Every other outcome stops the redraw: an
 * outage or a refusal (`failed:`), a home with this year's days only (allowed 1 in 30 here, but never drawn away),
 * one elsewhere, and `NotListed` either way.
 */
const AGAIN: ReadonlyArray<string> = ["noSchedule", "missedPlain", "missedSuffix"]

/** What one home means for the redraw. */
export const judge = (home: Home): Exclude<Stop, "cap"> | "again" =>
  !home.faithful
    ? "unfaithful"
    : home.outcome === "nextYear"
    ? "found"
    : AGAIN.includes(home.outcome)
    ? "again"
    : "unfaithful"

/** The counts {@link kept} reads: a `Tally`'s. */
export interface Counts {
  readonly tried: number
  readonly failed: ReadonlyArray<string>
  readonly uncarriedShown: number
  readonly noTownPages: number
  readonly stoppedTypes: Readonly<Record<string, number>>
  readonly notListedButShown: number
  readonly differentDays: ReadonlyArray<string>
  readonly differentTypes: ReadonlyArray<string>
  readonly unknownPairs: ReadonlyArray<string>
}

/**
 * Whether a full calendar's sample keeps every rule `strict` checks except the outcomes {@link judge} reads: nothing
 * failed, no declared type shown, Tynaarlo's bounds, the page's days and bins exactly, every dated type mapped or known.
 */
export const kept = (t: Counts, code: string): boolean =>
  t.failed.length === 0 &&
  t.uncarriedShown === 0 &&
  Tynaarlo.noTownWithin(t.noTownPages, t.tried) &&
  Tynaarlo.paperStopped(code, t.stoppedTypes) === 0 &&
  t.notListedButShown === 0 &&
  t.differentDays.length === 0 &&
  t.differentTypes.length === 0 &&
  Arr.difference(t.unknownPairs, KNOWN_UNMAPPED).length === 0

/** The redraw for a night's own homes in `code` (`Redraw.forNight`): none unless a cap applies there and it is needed. */
export const forNight = <H extends Home, E, R>(
  code: string,
  first: ReadonlyArray<H>,
  next: Effect.Effect<H, E, R>
): Effect.Effect<Redraw.Redrawn<H> | undefined, E, R> => Redraw.forNight(CAP[code], first, next, judge)
