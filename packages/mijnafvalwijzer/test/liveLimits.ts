/**
 * The live test's time limits (`live.test.ts`), by the number of addresses asked for (`KLIKO_LIVE_SAMPLES`): in a
 * module of their own, so `liveLimits.test.ts` checks them offline. The nightly six homes keep the limits they had
 * before they grew with the sample; an admission sample of 30 to 100 homes gets time for its size.
 */
import { LiveSample } from "@kliko/pdok/testing"
import { CAP } from "./redraw.ts"

/** The time each address of a partial entry gets in its limits (paced, one at a time). */
export const PARTIAL_PER_ADDRESS = 10_000

/**
 * Where the calendar lists some addresses only, a recheck draws this many
 * times the usual addresses per round, so its rounds (at most 3 x 60 = 180
 * addresses) reach 30 homes with a calendar: Rotterdam's four proof runs had
 * one in about three (42 in 119).
 */
export const PARTIAL_DRAW_FACTOR = 2

/** The usual recheck's limit (5 s an address drawn; forced once: 56 addresses in 81 s). */
export const RECHECK_LIMIT = LiveSample.recheckLimit(5_000)

/** A partial entry's recheck limit, scaled with its draws. */
export const PARTIAL_RECHECK_LIMIT = LiveSample.recheckLimit(PARTIAL_PER_ADDRESS) * PARTIAL_DRAW_FACTOR

/** Addresses a partial entry's first sample asks for: 30 at least, so a sample nearly always holds a home with a calendar. */
export const partialSamples = (samples: number): number => Math.max(samples, LiveSample.TOLERANCE)

/**
 * The first sample's own limit: 180 s for six homes, 30 s a home beyond (`LiveSample.firstLimit`); a partial entry's,
 * 10 s an address it asks. Where the redraw applies (`redraw.ts`, its `cap` of homes in all), room for the cap.
 */
export const firstLimit = (samples: number, partial: boolean, cap = 0): number =>
  partial ? partialSamples(samples) * PARTIAL_PER_ADDRESS : LiveSample.firstLimit(Math.max(samples, cap))

/**
 * The test's own timeout: room for the longer of a first sample and its recheck, plain or partial (2,110 s for six
 * homes), with the largest redraw cap in the plain first sample. A redraw and a recheck never both run: after a
 * redraw the night has a home with next year's days and none with this year's only, or it has failed.
 */
export const testTimeout = (samples: number): number =>
  Math.max(firstLimit(samples, false, Math.max(0, ...Object.values(CAP))) + RECHECK_LIMIT, firstLimit(samples, true) + PARTIAL_RECHECK_LIMIT) + 10_000
