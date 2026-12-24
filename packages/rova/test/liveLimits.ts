/**
 * The live test's time limits (`live.test.ts`), by the number of addresses asked for (`KLIKO_LIVE_SAMPLES`): in a
 * module of their own, so `liveLimits.test.ts` checks them offline. The nightly six homes keep the limits they had
 * before they grew with the sample; an admission sample of 30 to 100 homes gets time for its size.
 */
import { LiveSample } from "@kliko/pdok/testing"

/** The first sample's own limit: 180 s for six homes, 30 s a home beyond (`LiveSample.firstLimit`). */
export const firstLimit = (samples: number): number => LiveSample.firstLimit(samples)

/** The test's own timeout: its one sample, which has no recheck (180 s for six homes, as before). */
export const testTimeout = (samples: number): number => firstLimit(samples)
