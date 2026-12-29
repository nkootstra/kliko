/**
 * Homes with only Christmas-tree days (`seasonalOnly`), and what the bins of the other homes show. BurgerPortaal lists
 * days from today only, so late in December a home whose next-year bins are not published yet looks like a home with
 * no bins: with a tree day in January, it reads as tree-only. The owner allows tree-only homes where the portal shows
 * the same (24 December 2026), so there is no limit on them; but for an organisation watched here the run makes the
 * difference visible and fails where it can:
 *
 * - a home with a bin day in what is left of December and none next year fails the run (`decemberWithoutNextYear`);
 * - every sample reports, for its homes with bin days, how many have days in what is left of this year, next year, and
 *   both (`countBinYears`);
 * - every sample reports its tree-only homes (`seasonalOnly`), and the organisation stays out of the registry's merge
 *   until the owner has seen that share (`TREE_ONLY_SEEN`, checked offline by `leiden.test.ts`).
 *
 * Counts only, never an address or a date.
 */
import { PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Option from "effect/Option"

/** Organisations whose runs are watched for tree-only homes. */
export const TREE_ONLY_WATCH: ReadonlySet<string> = new Set(["gemeente-leiden"])

/**
 * Each watched organisation's tree-only share as the owner has seen it, per municipality: the counts line, quoted, and
 * the day the owner saw it. An organisation watched without one fails the offline guard, so its branch stays unmerged.
 */
export const TREE_ONLY_SEEN: Readonly<Record<string, Readonly<Record<string, TreeOnlySeen>>>> = {
  // Random homes, admission run of 27 December 2026 (seed 2712546).
  "gemeente-leiden": { "0546": { seen: "2026-12-28", share: "23 of 30" } }
}

/** What the owner saw: the day (`YYYY-MM-DD`) and the tree-only share as counts ("3 of 30"). */
export interface TreeOnlySeen {
  readonly seen: string
  readonly share: string
}

/**
 * Whether an entry records what the owner saw: `seen` a real date written `YYYY-MM-DD`, and `share` in the counts form
 * "N of M" with N at most M. An empty or half-filled entry is not a share seen.
 */
export const isSeen = (entry: TreeOnlySeen | undefined): boolean => {
  if (entry === undefined || !/^\d{4}-\d{2}-\d{2}$/.test(entry.seen)) return false
  const [year = 0, month = 0, day = 0] = entry.seen.split("-").map(Number)
  const real = Option.isSome(PlainDate.fromParts({ year, month, day }))
  const counts = /^(\d+) of (\d+)$/.exec(entry.share)
  return real && counts !== null && Number(counts[1]) <= Number(counts[2]) && Number(counts[2]) > 0
}

/** For one home with bin days: whether they fall in what is left of this year, in next year, or both. */
export type BinYears = "thisYear" | "nextYear" | "both"

/** Which years a home's bin days fall in, by `today`'s year; `undefined` for a home with none. */
export const binYears = (today: PlainDate.PlainDate, dates: ReadonlyArray<PlainDate.PlainDate>): BinYears | undefined => {
  const year = PlainDate.toParts(today).year
  const years = Arr.map(dates, (d) => PlainDate.toParts(d).year)
  const now = Arr.some(years, (y) => y === year)
  const next = Arr.some(years, (y) => y === year + 1)
  return now && next ? "both" : now ? "thisYear" : next ? "nextYear" : undefined
}

/**
 * The homes with bin days: `december` with a day in what is left of this year (December, late in the year), `nextYear`
 * with a day next year, `both` with both.
 */
export const countBinYears = (homes: ReadonlyArray<BinYears>) => {
  const both = Arr.filter(homes, (h) => h === "both").length
  return {
    december: Arr.filter(homes, (h) => h === "thisYear").length + both,
    nextYear: Arr.filter(homes, (h) => h === "nextYear").length + both,
    both
  }
}

/** In December, the homes with a bin day left this year and none next year: each one fails a watched run. */
export const decemberWithoutNextYear = (today: PlainDate.PlainDate, bins: ReturnType<typeof countBinYears>): number =>
  PlainDate.toParts(today).month === 12 ? bins.december - bins.both : 0
