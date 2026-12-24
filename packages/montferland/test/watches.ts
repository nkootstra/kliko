/**
 * The judgement behind the live test's Montferland watch, pure so it is
 * unit-tested apart from the site (`watches.test.ts`). Never an address.
 *
 * Montferland is left out because its afvalwijzer lists 2027's paper days
 * only through February for most homes (17 December 2026), while 2026 has
 * paper every month. The watch reuses the live test's own sample, so it costs
 * no extra requests: a home whose paper in 2027 runs past February is
 * "full", one whose paper stops by February is "short", and one with no paper
 * in 2027 is not judged. The watch is due once no sampled home is short and
 * at least one is full. The live test says "due" only when 30 fresh homes agree
 * (a small nightly sample can miss the homes still short); then the app's
 * disagreements and the refused addresses are settled, and Montferland is
 * proven at 30 homes and served.
 */
import { PlainDate } from "@kliko/core"
import type { PublicationWatch } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"

/**
 * The year whose paper the watch waits for. Montferland is left out because 2027's paper is listed
 * only through February, so the watch judges 2027 on every night, before and after the year turns.
 * Read from the date instead ("next year"), it would judge 2028 from 1 January, when no home has
 * paper yet: every home unjudged, "could not judge" every night, and never "due" for 2027.
 */
export const PAPER_YEAR = 2027

/** One home's paper in {@link PAPER_YEAR}: how far it runs. */
export type Paper = "full" | "short" | "none"

/**
 * A home's paper from its printed paper days (`YYYY-MM-DD`), judged in {@link PAPER_YEAR} only. It takes
 * no year, so no caller can hand it one read from the date.
 */
export const judge = (paperDays: ReadonlyArray<string>): Paper => {
  const inYear = Arr.filter(paperDays, (day) => day.startsWith(`${PAPER_YEAR}-`))
  return inYear.length === 0 ? "none" : Arr.some(inYear, (day) => day >= `${PAPER_YEAR}-03-01`) ? "full" : "short"
}

/**
 * The first day the live test reads a home's days from on `today`: 1 January of {@link PAPER_YEAR} while that year
 * runs, otherwise today. From today alone, a home whose paper stops in February reads as "none" from March on, not
 * "short", and the watch (and a 30-home run) would see no short home where every home is still short. Before the
 * year it is today (nothing of it has passed); after it, today too, since the range Kliko takes (at most two calendar
 * years) could not reach back, and the watch is moot by then.
 */
export const readFrom = (today: PlainDate.PlainDate): PlainDate.PlainDate =>
  PlainDate.toParts(today).year === PAPER_YEAR ? PlainDate.firstOfYear(PAPER_YEAR) : today

/**
 * The first night the full sample runs every night again: Monday 25 January 2027, the week Montferland expects every
 * home's 2027 paper to be complete ("in de laatste week van januari", montferland.info/afval). Before it, nights
 * run the lighter watch ({@link fullSampleOn}).
 */
export const FULL_FROM = "2027-01-25"

/**
 * Whether tonight's check asks the full sample: both strata, the month views from today through 2027 and the app.
 * It does when the run asks for it (`asked`: a weekly night, `KLIKO_LIVE_WEEKLY` on Mondays, or an admission-size
 * sample of 30 homes) and every night from {@link FULL_FROM}. On other nights before then it runs the lighter watch:
 * each home's 2027 paper through Kliko, and the month view of {@link CHECK_MONTH} only.
 */
export const fullSampleOn = (today: PlainDate.PlainDate, asked: boolean): boolean => asked || today >= FULL_FROM

/**
 * The month the lighter watch compares in full with the afvalwijzer's month view: the first after February in
 * {@link PAPER_YEAR}. The homes with their paper in full on 17 December 2026 had about 13 paper days a year, about one
 * every four weeks, so March has paper for them. Every stream is compared that month, not only paper: a printable
 * calendar Kliko stops reading after February, which would keep every home "short" and the watch "not yet" for good,
 * fails the night here instead.
 */
export const CHECK_MONTH = { year: PAPER_YEAR, month: 3 } as const

/** The days (`YYYY-MM-DD|TYPE`) that fall in {@link CHECK_MONTH}. */
export const inCheckMonth = (days: ReadonlyArray<string>): ReadonlyArray<string> =>
  Arr.filter(days, (day) => day.startsWith(`${CHECK_MONTH.year}-${String(CHECK_MONTH.month).padStart(2, "0")}-`))

/** The days the watch reads a home's paper from, the recheck and the lighter watch alike: all of {@link PAPER_YEAR}. */
export const PAPER_RANGE = { from: PlainDate.firstOfYear(PAPER_YEAR), to: PlainDate.lastOfYear(PAPER_YEAR) } as const

/** What a lighter night counts, for {@link lighterBroken}. */
export interface Lighter {
  readonly failed: ReadonlyArray<string>
  readonly differentDays: ReadonlyArray<string>
  readonly elsewhere: number
  readonly oracleFindsKlikoMisses: number
  readonly noDaysSiteHas: number
  readonly unknownTypes: ReadonlyArray<string>
}

/**
 * The rules a lighter night breaks, in fixed words (none: it holds): nothing failed, the month view's days in
 * {@link CHECK_MONTH} exactly, nothing elsewhere, nothing the site signs in that Kliko misses, no home without days in
 * Kliko that has days in the month view, and every stream name mapped or known.
 */
export const lighterBroken = (tally: Lighter, knownUnmapped: ReadonlyArray<string>): ReadonlyArray<string> => [
  ...(tally.failed.length > 0 ? [`lookups failed: ${tally.failed.join("; ")}`] : []),
  ...(tally.differentDays.length > 0 ? [`days differ from the month view of ${CHECK_MONTH.year}-0${CHECK_MONTH.month}: ${tally.differentDays.join("; ")}`] : []),
  ...(tally.elsewhere > 0 ? [`${tally.elsewhere} resolved at another collector`] : []),
  ...(tally.oracleFindsKlikoMisses > 0 ? [`${tally.oracleFindsKlikoMisses} signed in by the afvalwijzer, "not found" in Kliko`] : []),
  ...(tally.noDaysSiteHas > 0 ? [`${tally.noDaysSiteHas} with no day in Kliko and days on the afvalwijzer`] : []),
  ...Arr.map(Arr.filter(tally.unknownTypes, (name) => !Arr.contains(knownUnmapped, name)), (name) => `a stream no rule maps: ${name}`)
]

/** What the watch needs from a live sample. */
export interface Sampled {
  readonly paper: ReadonlyArray<Paper>
  readonly failed: ReadonlyArray<string>
}

/** The fewest full homes the 30-home recheck needs before it may say "due": two in three. */
export const RECHECK_MIN_FULL = 20

/**
 * The sample as a publication watch's counts: every short home is "not yet".
 * The full homes count as published only when no home is short, no lookup
 * failed, and there are at least `minFull` of them; otherwise they are not
 * judged, so the verdict is "not yet" (a short home) or "could not judge"
 * (failures, too few full homes), never "due".
 */
export const reach = (tally: Sampled, minFull = 1): PublicationWatch.Counts => {
  const short = Arr.filter(tally.paper, (p) => p === "short").length
  const full = Arr.filter(tally.paper, (p) => p === "full").length
  const published = short === 0 && tally.failed.length === 0 && full >= minFull
  return {
    asked: tally.paper.length + tally.failed.length,
    published: published ? full : 0,
    notYet: short,
    unjudged: Arr.filter(tally.paper, (p) => p === "none").length + (published ? 0 : full),
    failed: tally.failed
  }
}
