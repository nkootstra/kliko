/**
 * When the live block of `live.test.ts` runs: the one place that reads `KLIKO_LIVE` and `KLIKO_LIVE_ADMIT` for it,
 * so `pause.test.ts` can pin it. Test-side only: the SDK never reads either.
 */

/** The environment as `process.env` gives it. */
export type Env = Readonly<Record<string, string | undefined>>

/** A local admission run while paused: `KLIKO_LIVE_ADMIT` set to exactly "1" (never by the nightly workflow). */
export const admitted = (env: Env): boolean => env["KLIKO_LIVE_ADMIT"] === "1"

/**
 * Whether the live block runs: only with `KLIKO_LIVE` exactly "1", and while BurgerPortaal is paused only on a
 * local admission run. With the nightly's environment and the pause on, it is false, so nothing is asked of
 * BurgerPortaal even though the nightly has the key.
 */
export const liveRuns = (env: Env, paused: boolean): boolean => env["KLIKO_LIVE"] === "1" && (!paused || admitted(env))
