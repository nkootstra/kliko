/**
 * The live test's time limits (`live.test.ts`), by the number of addresses asked for (`KLIKO_LIVE_SAMPLES`): in a
 * module of their own, so `liveLimits.test.ts` checks them offline. The nightly six homes keep the limits they had
 * before they grew with the sample; an admission sample of 30 to 100 homes gets time for its size.
 */
import { LiveSample } from "@kliko/pdok/testing"

/** The first sample's limit for the nightly six homes: 300 s, as before it grew with the sample. */
export const FIRST_LEAST = 300_000

/** The first sample's own limit: 300 s for six homes, 50 s a home beyond, as in the nightly run (`LiveSample.firstLimit`). */
export const firstLimit = (samples: number): number => LiveSample.firstLimit(samples, FIRST_LEAST)

/** The test's own timeout: its one sample, which has no recheck (300 s for six homes, as before). */
export const testTimeout = (samples: number): number => firstLimit(samples)
