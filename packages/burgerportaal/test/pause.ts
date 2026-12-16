/**
 * When the live block runs: only with `KLIKO_LIVE=1`, and while BurgerPortaal is paused only when a local
 * admission also sets `KLIKO_LIVE_ADMIT=1` (never the nightly workflow; `pause.test.ts` pins both).
 */
export const liveRuns = (env: Readonly<Record<string, string | undefined>>, paused: boolean): boolean =>
  env["KLIKO_LIVE"] === "1" && (!paused || env["KLIKO_LIVE_ADMIT"] === "1")
