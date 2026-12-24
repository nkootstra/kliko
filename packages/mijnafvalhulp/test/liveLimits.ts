/**
 * The live test's time limits (`live.test.ts`), by the number of addresses asked for (`KLIKO_LIVE_SAMPLES`): in a
 * module of their own, so `liveLimits.test.ts` checks them offline. The nightly six homes keep the limits they had
 * before they grew with the sample; an admission sample of 30 to 100 homes gets time for its size.
 */
import { LiveSample } from "@kliko/pdok/testing"

/** The first sample's share of the test for the nightly six homes: 15 minutes, as before the allowance. */
export const FIRST_SHARE = 900_000

/** A recheck's own bound: 20 s an address (about ten requests, one a second, and the oracle's). */
export const RECHECK_LIMIT = LiveSample.recheckLimit(20_000)

/**
 * The test's own timeout: the first sample's share (15 minutes for six homes, 150 s a home beyond, as in the nightly
 * run: `LiveSample.firstLimit`) and its recheck; 45 minutes for six homes, as before.
 */
export const testTimeout = (samples: number): number => LiveSample.firstLimit(samples, FIRST_SHARE) + RECHECK_LIMIT

/**
 * The first sample's own limit: the test's whole timeout, so a nightly first sample is never cut earlier than the
 * test's timeout cut it before. A first sample that uses it all leaves no time for a recheck, as before.
 */
export const firstLimit = (samples: number): number => testTimeout(samples)
