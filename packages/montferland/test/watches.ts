/**
 * The judgement behind the live test's Montferland watch, pure so it is
 * unit-tested apart from the site (`watches.test.ts`). Never an address.
 *
 * Montferland is left out because its afvalwijzer lists 2027's paper days
 * only through February for most homes (17 December 2026), while 2026 has
 * paper every month. The watch reuses the live test's own sample, so it costs
 * no extra requests: a home whose paper next year runs past February is
 * "full", one whose paper stops by February is "short", and one with no paper
 * next year is not judged. The watch is due once no sampled home is short and
 * at least one is full. The live test says "due" only when 30 fresh homes agree
 * (a small nightly sample can miss the homes still short); then the app's
 * disagreements and the refused addresses are settled, and Montferland is
 * proven at 30 homes and served.
 */
import type { PublicationWatch } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"

/** One home's paper next year: how far it runs. */
export type Paper = "full" | "short" | "none"

/** A home's paper from next year's printed paper days (`YYYY-MM-DD`). */
export const judge = (nextYear: number, paperDays: ReadonlyArray<string>): Paper => {
  const inYear = Arr.filter(paperDays, (day) => day.startsWith(`${nextYear}-`))
  return inYear.length === 0 ? "none" : Arr.some(inYear, (day) => day >= `${nextYear}-03-01`) ? "full" : "short"
}

/** What the watch needs from a live sample. */
export interface Sampled {
  readonly paper: ReadonlyArray<Paper>
  readonly failed: ReadonlyArray<string>
}

/**
 * The sample as a publication watch's counts: every short home is "not yet";
 * the full homes count as published only when no home is short (a sample
 * with any short home is not yet, however many are full).
 */
export const reach = (tally: Sampled): PublicationWatch.Counts => {
  const short = Arr.filter(tally.paper, (p) => p === "short").length
  const full = Arr.filter(tally.paper, (p) => p === "full").length
  return {
    asked: tally.paper.length + tally.failed.length,
    published: short === 0 ? full : 0,
    notYet: short,
    unjudged: Arr.filter(tally.paper, (p) => p === "none").length + (short === 0 ? 0 : full),
    failed: tally.failed
  }
}
