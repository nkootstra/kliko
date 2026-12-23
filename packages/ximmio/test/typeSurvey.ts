/**
 * The judgements behind the opt-in type survey (`live-survey.test.ts`), pure so they are unit-tested apart from Ximmio
 * (`typeSurvey.test.ts`). Counts in, counts out: never an address.
 *
 * A home's regular types in October to December of the year before (`baseline`) are compared with its types from
 * 1 February of the surveyed year on (January is left out: a calendar published only through January is not a
 * year). That is how the ACV gaps of 23 December 2026 were found (`VERIFICATION.md`, "Where the 2027 gaps are"): a
 * home can keep some days and lose a type, which the nightly live test never sees.
 */
import * as Arr from "effect/Array"

/** Not a household's own bin, as in the live test: a home with only these has no kerbside collection of its own. */
export const NOT_REGULAR: ReadonlyArray<string> = ["TREE", "BRANCHES", "TEXTILE", "MOBILE_DROP_OFF"]

/** One type's days for a home: `key` is `PickupType.key`, `unverified` an unmapped type. */
export interface Days {
  readonly key: string
  readonly unverified: boolean
  readonly dates: ReadonlyArray<string>
}

/**
 * - `complete`: every baseline type has days in the year.
 * - `loseOne`: days in the year, but not for every baseline type.
 * - `none`: baseline types, no regular day in the year.
 * - `new`: no baseline, days in the year (or a collector that starts that year).
 * - `outside`: regular days, but only outside both windows (in January of the year, say).
 * - `treeOnly`: no regular day at all, a Christmas-tree round.
 * - `noSchedule`: no regular day at all.
 */
export type Outcome = "complete" | "loseOne" | "none" | "new" | "outside" | "treeOnly" | "noSchedule"

export interface Profile {
  readonly outcome: Outcome
  /** Regular types in the baseline. */
  readonly had: ReadonlyArray<string>
  /** Regular types from 1 February of the year. */
  readonly has: ReadonlyArray<string>
  /** Baseline types without days in the year. */
  readonly lost: ReadonlyArray<string>
}

export const profile = (days: ReadonlyArray<Days>, year: number): Profile => {
  const regular = Arr.filter(days, (d) => !d.unverified && !Arr.contains(NOT_REGULAR, d.key))
  const typesWhere = (keep: (date: string) => boolean) =>
    Arr.dedupe(Arr.map(Arr.filter(regular, (d) => Arr.some(d.dates, keep)), (d) => d.key))
  const had = typesWhere((d) => d >= `${year - 1}-10-01` && d <= `${year - 1}-12-31`)
  const has = typesWhere((d) => d >= `${year}-02-01` && d <= `${year}-12-31`)
  const lost = Arr.filter(had, (k) => !Arr.contains(has, k))
  const any = Arr.some(regular, (d) => d.dates.length > 0)
  const outcome: Outcome = had.length > 0
    ? (has.length === 0 ? "none" : lost.length > 0 ? "loseOne" : "complete")
    : has.length > 0
    ? "new"
    : any
    ? "outside"
    : Arr.some(days, (d) => d.key === "TREE" && d.dates.length > 0)
    ? "treeOnly"
    : "noSchedule"
  return { outcome, had, has, lost }
}

/** A home that was not judged: not found (code 164 counted as such, unconfirmed), no matching unit, an empty draw. */
export type Miss = "notFound" | "notFound164" | "unitMissing" | "drawEmpty"

export type Home = Profile | { readonly miss: Miss }

const bump = (counts: Readonly<Record<string, number>>, keys: ReadonlyArray<string>): Record<string, number> =>
  Arr.reduce(keys, { ...counts }, (acc, k) => ({ ...acc, [k]: (acc[k] ?? 0) + 1 }))

export interface Tally {
  readonly tried: number
  readonly outcomes: Readonly<Record<string, number>>
  /** For `none` homes: the baseline types they had. */
  readonly noneHad: Readonly<Record<string, number>>
  /** For `loseOne` homes: the types they lost. */
  readonly lostTypes: Readonly<Record<string, number>>
  /** Types with days in the year, over every judged home. */
  readonly hasTypes: Readonly<Record<string, number>>
}

export const tally = (homes: ReadonlyArray<Home>): Tally =>
  Arr.reduce(homes, { tried: 0, outcomes: {}, noneHad: {}, lostTypes: {}, hasTypes: {} } as Tally, (t, h) => ({
    tried: t.tried + 1,
    outcomes: bump(t.outcomes, ["miss" in h ? h.miss : h.outcome]),
    noneHad: "miss" in h || h.outcome !== "none" ? t.noneHad : bump(t.noneHad, h.had),
    lostTypes: "miss" in h || h.outcome !== "loseOne" ? t.lostTypes : bump(t.lostTypes, h.lost),
    hasTypes: "miss" in h ? t.hasTypes : bump(t.hasTypes, h.has)
  }))

/**
 * - `noBaseline`: no home had a baseline day. The collector returned no days for the year before (it dropped them
 *   after New Year, or started this year), so the comparison is impossible: never admit on it.
 * - `gaps`: some home has no days in the year, lost a type, has days only outside both windows, or has only a
 *   Christmas-tree round.
 * - `complete`: every home with a baseline kept every type.
 */
export type Verdict = "noBaseline" | "gaps" | "complete"

export const verdict = (t: Tally): Verdict => {
  const n = (o: Outcome) => t.outcomes[o] ?? 0
  return n("complete") + n("loseOne") + n("none") === 0
    ? "noBaseline"
    : n("loseOne") + n("none") + n("treeOnly") + n("outside") > 0
    ? "gaps"
    : "complete"
}

/** Consecutive code-164 answers after which the survey stops: with no confirmation, a 164 outage would read as many unknown addresses. */
export const MAX_REFUSALS_IN_A_ROW = 8
