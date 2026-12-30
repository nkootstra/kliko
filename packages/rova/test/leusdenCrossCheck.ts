/**
 * The judgements behind the opt-in Leusden cross-check (`live-crosscheck.test.ts`), pure so they are unit-tested
 * apart from both sites (`leusdenCrossCheck.test.ts`). Counts in, counts out: never an address.
 *
 * Leusden (0327) moves from Remondis, whose calendar is on MijnAfvalwijzer, to ROVA on 1 January 2027. ROVA knew
 * homes there with no 2027 day that had kerbside days at MijnAfvalwijzer late in 2026 (`VERIFICATION.md`, "Leusden:
 * not admitted yet"), and Kliko would show them as having no pickups. For the same random homes this compares each
 * home's regular types at MijnAfvalwijzer in October to December of the year before (the baseline) with its days at
 * ROVA in the year. #84's acceptance criterion: no home with baseline days is known at ROVA without a day.
 *
 * Some MijnAfvalwijzer pages drop this year's past dates (its README), so late in December a page can show only the
 * last days of the year. A monthly type whose last pickup has passed would then leave the baseline silently, and a
 * home losing it at ROVA would pass. So a home is compared only when its page still shows a regular day before
 * 1 December (`REACH`); one that does not is `shortBaseline`, counted, never one of the compared homes. The types such a
 * page does show are real, though: each must have a day at ROVA in the year, or the home is a short gap
 * (`shortEmptyAtRova`, `shortLoseType`, `shortUnknownAtRova`, `shortElsewhereAtRova`), which fails the check.
 */
import * as Arr from "effect/Array"

/** Not a household's own bin, as in the live tests: a home with only these has no kerbside collection of its own. */
export const NOT_REGULAR: ReadonlyArray<string> = ["TREE", "BRANCHES", "TEXTILE", "MOBILE_DROP_OFF"]

/** One type's days for a home: `key` is `PickupType.key`, `unverified` an unmapped type. */
export interface Days {
  readonly key: string
  readonly unverified: boolean
  readonly dates: ReadonlyArray<string>
}

/** The regular types with a day between `from` and `to` (ISO dates, inclusive). */
export const typesWithin = (days: ReadonlyArray<Days>, from: string, to: string): ReadonlyArray<string> =>
  Arr.dedupe(
    Arr.map(
      Arr.filter(days, (d) => !d.unverified && !Arr.contains(NOT_REGULAR, d.key) && Arr.some(d.dates, (x) => x >= from && x <= to)),
      (d) => d.key
    )
  )

/** A page must show a regular day of the year before earlier than this (month-day) for its home to be compared. */
export const REACH = "12-01"

/** The earliest regular day a home's page shows in the year before `year`, if any. */
export const earliest = (days: ReadonlyArray<Days>, year: number): string | undefined => {
  const regular = Arr.filter(days, (d: Days) => !d.unverified && !Arr.contains(NOT_REGULAR, d.key))
  const dates = Arr.filter(Arr.flatMap(regular, (d: Days) => d.dates), (x: string) => x >= `${year - 1}-01-01` && x <= `${year - 1}-12-31`)
  return Arr.reduce(dates, undefined as string | undefined, (min: string | undefined, x: string) => min === undefined || x < min ? x : min)
}

/** The regular types a home had at MijnAfvalwijzer in October to December of the year before `year`. */
export const baseline = (days: ReadonlyArray<Days>, year: number): ReadonlyArray<string> =>
  typesWithin(days, `${year - 1}-10-01`, `${year - 1}-12-31`)

/** What ROVA said about a home: not known, known in another of its municipalities, or known with these days. */
export type AtRova =
  | { readonly kind: "unknown" }
  | { readonly kind: "elsewhere" }
  | { readonly kind: "known"; readonly days: ReadonlyArray<Days> }

/**
 * - `noBaseline`: no regular day at MijnAfvalwijzer in the baseline (a home without kerbside bins, or a page that no
 *   longer shows the year before). Not compared, and never evidence either way.
 * - `shortBaseline`: baseline days, but the page shows none before 1 December ({@link REACH}): types whose last
 *   pickup has passed may be missing, so not compared either.
 * - `complete`: known at ROVA, with a day in the year for every baseline type.
 * - `loseType`: known at ROVA with days in the year, but not for every baseline type.
 * - `emptyAtRova`: known at ROVA, no regular day in the year: the blocker.
 * - `unknownAtRova`: ROVA does not know the address.
 * - `elsewhereAtRova`: ROVA puts the address in another of its municipalities.
 * - `shortEmptyAtRova`, `shortLoseType`, `shortUnknownAtRova`, `shortElsewhereAtRova`: a short baseline that ROVA lacks a
 *   type it shows for, by ROVA's answer as above: a gap, and still not one of the compared homes.
 */
export type Outcome =
  | "noBaseline"
  | "shortBaseline"
  | "complete"
  | "loseType"
  | "emptyAtRova"
  | "unknownAtRova"
  | "elsewhereAtRova"
  | "shortEmptyAtRova"
  | "shortLoseType"
  | "shortUnknownAtRova"
  | "shortElsewhereAtRova"

export interface Compared {
  readonly outcome: Outcome
  /** Baseline types without a day at ROVA in the year. */
  readonly lost: ReadonlyArray<string>
  /** The earliest regular day the home's MijnAfvalwijzer page shows in the year before, if any. */
  readonly earliest?: string
}

/** One home: its MijnAfvalwijzer days against what ROVA said. */
export const compare = (maw: ReadonlyArray<Days>, rova: AtRova, year: number): Compared => {
  const had = baseline(maw, year)
  const first = earliest(maw, year)
  const reach = first === undefined ? {} : { earliest: first }
  if (had.length === 0) return { outcome: "noBaseline", lost: [], ...reach }
  // A short baseline still shows real types: each needs a day at ROVA, but the home is never one of the compared.
  const short = first === undefined || first >= `${year - 1}-${REACH}`
  if (rova.kind === "unknown") return { outcome: short ? "shortUnknownAtRova" : "unknownAtRova", lost: had, ...reach }
  if (rova.kind === "elsewhere") return { outcome: short ? "shortElsewhereAtRova" : "elsewhereAtRova", lost: had, ...reach }
  const has = typesWithin(rova.days, `${year}-01-01`, `${year}-12-31`)
  const lost = Arr.filter(had, (k) => !Arr.contains(has, k))
  if (short) return { outcome: has.length === 0 ? "shortEmptyAtRova" : lost.length > 0 ? "shortLoseType" : "shortBaseline", lost, ...reach }
  return { outcome: has.length === 0 ? "emptyAtRova" : lost.length > 0 ? "loseType" : "complete", lost, ...reach }
}

/** A home drawn but not compared: no address drawn, or MijnAfvalwijzer does not know it. */
/** `repeat`: an address drawn before in this run, never asked or counted twice. */
export type Miss = "drawEmpty" | "repeat" | "notAtMaw" | "unitMissing"

export type Home = Compared | { readonly miss: Miss }

export interface Tally {
  readonly drawn: number
  /** Homes compared: regular days at MijnAfvalwijzer in the baseline, and a page reaching back before 1 December. */
  readonly baseline: number
  /** Homes found at MijnAfvalwijzer but not among the compared (`noBaseline`, `shortBaseline` and the short gaps). */
  readonly dropped: number
  /** Homes whose page shows a regular day of the year before earlier than 1 December. */
  readonly reachBeforeDecember: number
  /** The earliest regular day of the year before over all homes' pages: a date only, never which home. */
  readonly earliest: string | null
  readonly outcomes: Readonly<Record<string, number>>
  /** Per type, how many baseline homes lost it at ROVA (`emptyAtRova` and `loseType` homes; not the unknown ones). */
  readonly lostTypes: Readonly<Record<string, number>>
  /** How many baseline homes known at ROVA lost how many types: `{ "0": 27, "1": 2, "3": 1 }`. */
  readonly lostPerHome: Readonly<Record<string, number>>
}

/** The short gaps: a short baseline that ROVA lacks a shown type for. Gaps, never compared homes. */
export const SHORT_GAPS: ReadonlyArray<Outcome> = ["shortEmptyAtRova", "shortLoseType", "shortUnknownAtRova", "shortElsewhereAtRova"]

const bump = (record: Readonly<Record<string, number>>, key: string): Readonly<Record<string, number>> => ({
  ...record,
  [key]: (record[key] ?? 0) + 1
})

export const tally = (homes: ReadonlyArray<Home>): Tally =>
  Arr.reduce(homes, {
    drawn: 0,
    baseline: 0,
    dropped: 0,
    reachBeforeDecember: 0,
    earliest: null,
    outcomes: {},
    lostTypes: {},
    lostPerHome: {}
  } as Tally, (t, home) => {
    if ("miss" in home) return { ...t, drawn: t.drawn + 1, outcomes: bump(t.outcomes, home.miss) }
    const dropped = home.outcome === "noBaseline" || home.outcome === "shortBaseline" || Arr.contains(SHORT_GAPS, home.outcome)
    const known = home.outcome === "complete" || home.outcome === "loseType" || home.outcome === "emptyAtRova"
    const first = home.earliest
    return {
      drawn: t.drawn + 1,
      baseline: t.baseline + (dropped ? 0 : 1),
      dropped: t.dropped + (dropped ? 1 : 0),
      reachBeforeDecember: t.reachBeforeDecember + (first !== undefined && first.slice(5) < REACH ? 1 : 0),
      earliest: first === undefined ? t.earliest : t.earliest === null || first < t.earliest ? first : t.earliest,
      outcomes: bump(t.outcomes, home.outcome),
      lostTypes: known ? Arr.reduce(home.lost, t.lostTypes, bump) : t.lostTypes,
      lostPerHome: known ? bump(t.lostPerHome, String(home.lost.length)) : t.lostPerHome
    }
  })

/** Homes with baseline days the check needs before it can pass: 30, as every admission. */
export const MIN_BASELINE = 30

/** Draws at most: earlier Leusden probes found baseline days at most homes drawn, so 90 leaves room. */
export const MAX_DRAWS = 90

/**
 * - `noBaseline`: fewer than {@link MIN_BASELINE} homes compared (homes whose pages show no day before 1 December
 *   are not compared), or no page reaching back before 1 December at all. Nothing to compare with: never a pass.
 * - `gaps`: a baseline home known at ROVA without a day, or that lost a type, or that ROVA does not know or places
 *   elsewhere, or a short gap. Leusden stays out; the counts go to the owner.
 * - `pass`: at least {@link MIN_BASELINE} baseline homes, every one known at ROVA with a day for each baseline type.
 */
export type Verdict = "noBaseline" | "gaps" | "pass"

export const verdict = (t: Tally): Verdict => {
  if (t.baseline < MIN_BASELINE || t.reachBeforeDecember === 0) return "noBaseline"
  const bad = (t.outcomes["emptyAtRova"] ?? 0) + (t.outcomes["loseType"] ?? 0) + (t.outcomes["unknownAtRova"] ?? 0) +
    (t.outcomes["elsewhereAtRova"] ?? 0) + Arr.reduce(SHORT_GAPS, 0, (n, k) => n + (t.outcomes[k] ?? 0))
  return bad > 0 ? "gaps" : "pass"
}
