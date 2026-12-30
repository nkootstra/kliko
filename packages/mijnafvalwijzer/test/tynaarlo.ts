/**
 * Tynaarlo's rules in the live test (`live.test.ts`), in a module of their own so `tynaarlo.test.ts` checks them
 * offline. Both hold for Tynaarlo (1730) only; see `VERIFICATION.md`, "Tynaarlo (1730)".
 *
 * 1. Pages whose heading names no town and which have no calendar, in two forms: a street but no town, and only
 *    the house number and postcode (no street either). The SDK answers such an address "Kliko cannot read this
 *    calendar" (lasting), never "not found" or "no pickups" (`schemas/Page.ts`). Elsewhere one such page is a failed
 *    lookup and fails the municipality. In Tynaarlo the owner accepted the first form on 24 December 2026, amending
 *    the decision of 17 December 2026, and the second the same day (told it was 5 of 120 pages), as long as both
 *    together stay rare: more than 3 in 30 sampled homes fails the test. A street but no town with days is read
 *    normally (as everywhere since #296); only the house number and postcode with days still fails, as does any
 *    other heading.
 * 2. Paper. Tynaarlo's paper is collected by clubs, and on 24 December 2026 its own page had no 2027 dates for 5 of
 *    9 routes. Kliko has no notice for a type that stops (MijnAfvalwijzer has no `leftOut`), so a home whose paper
 *    stops would silently lose it. The test counts each home's paper and fails on any home whose paper stops.
 */
import { assert } from "@effect/vitest"
import { PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"

/** The CBS code the two rules hold for. */
export const CODE = "1730"

/** The owner's decision that allows such pages in Tynaarlo. */
export const DECIDED = "2026-12-24"

/** The SDK's own fixed wording for such pages (`schemas/Page.ts`); `tynaarlo.test.ts` checks both against the SDK. */
export const NO_TOWN_ISSUE = "the page heading names no town and the page has no calendar"
export const NO_STREET_ISSUE = "the page heading names no street and no town and the page has no calendar"

/** A home's outcome (`LiveOutcome.failed`) that is such a page: its issue (after a schema path such as `(root): `) is one of these. */
export const isNoTownPage = (outcome: string): boolean => {
  const issue = /; issue: (?:\S+: )?(.*)$/.exec(outcome)?.[1]
  return outcome.startsWith("failed:") && (issue === NO_TOWN_ISSUE || issue === NO_STREET_ISSUE)
}

/** Such pages allowed among `tried` homes: 3 in 30 (6 in 60), and 1 for the nightly six. */
export const noTownAllowed = (tried: number): number => Math.max(1, Math.floor(tried / 10))

/** The failed outcomes that still fail, and how many were such pages (only in Tynaarlo; elsewhere none is set apart). */
export const splitFailed = (
  code: string,
  failed: ReadonlyArray<string>
): { readonly failed: ReadonlyArray<string>; readonly noTownPages: number } =>
  code === CODE
    ? { failed: Arr.filter(failed, (o) => !isNoTownPage(o)), noTownPages: Arr.filter(failed, isNoTownPage).length }
    : { failed, noTownPages: 0 }

/** Whether the pages set apart stay within the bound. */
export const noTownWithin = (noTownPages: number, tried: number): boolean => noTownPages <= noTownAllowed(tried)

/** A home's paper, by calendar year: this year and next, this year only, next year only, or none in either. */
export type PaperShape = "bothYears" | "thisYearOnly" | "nextYearOnly" | "none"

/** The shape of one home's paper days (Kliko's own answer, from the look-back on). */
export const paperShape = (
  pickups: ReadonlyArray<{ readonly date: PlainDate.PlainDate; readonly type: PickupType.PickupType }>,
  today: PlainDate.PlainDate
): PaperShape => {
  const year = PlainDate.toParts(today).year
  const years = Arr.map(Arr.filter(pickups, (p) => PickupType.key(p.type) === "PAPER"), (p) => PlainDate.toParts(p.date).year)
  const thisYear = Arr.contains(years, year)
  const nextYear = Arr.contains(years, year + 1)
  return thisYear && nextYear ? "bothYears" : thisYear ? "thisYearOnly" : nextYear ? "nextYearOnly" : "none"
}

/** Homes per shape, every shape present (0 when none), as flat counts the live tally can add up. */
export const countPaper = (shapes: ReadonlyArray<PaperShape>) => ({
  paperBothYears: Arr.filter(shapes, (s) => s === "bothYears").length,
  paperThisYearOnly: Arr.filter(shapes, (s) => s === "thisYearOnly").length,
  paperNextYearOnly: Arr.filter(shapes, (s) => s === "nextYearOnly").length,
  paperNone: Arr.filter(shapes, (s) => s === "none").length
})

/** Homes whose paper stopped (`stoppedTypes`), counted in Tynaarlo only: any one fails the test there. */
export const paperStopped = (code: string, stoppedTypes: Readonly<Record<string, number>>): number =>
  code === CODE ? stoppedTypes["PAPER"] ?? 0 : 0

/** Both rules on a tally, as `live.test.ts`'s `strict` asserts them for every municipality (they bind in Tynaarlo only). */
export const check = (
  tally: { readonly tried: number; readonly noTownPages: number; readonly stoppedTypes: Readonly<Record<string, number>> },
  code: string
): void => {
  assert.isTrue(
    noTownWithin(tally.noTownPages, tally.tried),
    `look at it: ${tally.noTownPages} of ${tally.tried} pages name no town and have no calendar (at most ${noTownAllowed(tally.tried)})`
  )
  // Kliko has no notice for a type that stops, so no Tynaarlo home's paper may stop.
  assert.strictEqual(paperStopped(code, tally.stoppedTypes), 0, "no Tynaarlo home's paper stops")
}
