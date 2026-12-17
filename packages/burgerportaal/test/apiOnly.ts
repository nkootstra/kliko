/**
 * Units the data API lists and the portal does not (the oracle's `no unit list`): Kliko answers them from the data
 * API, the portal opens nothing to compare. The owner accepted them on 17 December 2026 (VERIFICATION.md, "Turning it
 * on"); the nightly counts them as `apiOnly` and allows at most 1 in 30 homes per run, a run under 30 homes one.
 */
import type { UnknownReason } from "./oracle.ts"

/** At most 1 in {@link API_ONLY_RATE} homes of a run may be known to the data API only. */
export const API_ONLY_RATE = 30

/** The oracle's reason that marks a home only the data API knows: the bare number's form lists no unit to choose. */
export const isApiOnly = (unknownBecause: UnknownReason | undefined): boolean => unknownBecause === "no unit list"

/** At most `count` in `homes` is 1 in `n`: a run under `n` homes may have one. */
export const withinOneIn = (count: number, homes: number, n: number): boolean => count * n <= Math.max(homes, n)
