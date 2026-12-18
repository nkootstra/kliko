/**
 * How the live test judges a stream listed as not dated yet (`undated` in `Deployment.ts`), kept apart from
 * `live.test.ts` so it runs offline too.
 *
 * The order matters. A test stops at its first failed assertion, and the nightly summary files a failure under
 * "Due" when that first message starts with "due" (`scripts/live-summary.ts`, `isDue`). So a fault is asserted
 * before the reminder: a home that lists the stream undated yet gets no note is a bug in Kliko, and must never be
 * filed as a reminder because the deployment also dates the stream for another home that night.
 */
import { assert } from "@effect/vitest"

/** Per sampled home, counts only: see the live test for what each outcome means. */
export interface UndatedTally {
  readonly dated: number
  readonly noted: number
  readonly missing: number
}

/** Asserts a night's tally of one undated stream: the fault first, then the reminder, then that the stream was seen. */
export const judgeUndated = (tally: UndatedTally, deployment: string, icon: string): void => {
  assert.strictEqual(tally.missing, 0, `every home with ${icon} is told its days are not published yet`)
  assert.strictEqual(tally.dated, 0, `due: ${deployment} now dates ${icon}; drop it from \`undated\` in Deployment.ts`)
  assert.isAbove(tally.noted, 0, `some home lists ${icon}`)
}
