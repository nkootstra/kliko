/**
 * The judgements behind the opt-in Leusden cross-check (`live-crosscheck.test.ts`), pure so they are unit-tested
 * apart from both sites (`leusdenCrossCheck.test.ts`). Counts in, counts out: never an address.
 *
 * Leusden (0327) moves from Remondis, whose calendar is on MijnAfvalwijzer, to ROVA on 1 January 2027. ROVA knew
 * homes there with no 2027 day that had kerbside days at MijnAfvalwijzer late in 2026 (`VERIFICATION.md`, "Leusden:
 * not admitted yet"), and Kliko would show them as having no pickups. For the same random homes this compares each
 * home's regular types at MijnAfvalwijzer in October to December of the year before (the baseline) with its days at
 * ROVA in the year. #84's acceptance criterion: no home with baseline days is known at ROVA without a day.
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
 * - `complete`: known at ROVA, with a day in the year for every baseline type.
 * - `loseType`: known at ROVA with days in the year, but not for every baseline type.
 * - `emptyAtRova`: known at ROVA, no regular day in the year: the blocker.
 * - `unknownAtRova`: ROVA does not know the address.
 * - `elsewhereAtRova`: ROVA puts the address in another of its municipalities.
 */
export type Outcome = "noBaseline" | "complete" | "loseType" | "emptyAtRova" | "unknownAtRova" | "elsewhereAtRova"

export interface Compared {
  readonly outcome: Outcome
  /** Baseline types without a day at ROVA in the year. */
  readonly lost: ReadonlyArray<string>
}

/** One home: its MijnAfvalwijzer days against what ROVA said. */
export const compare = (maw: ReadonlyArray<Days>, rova: AtRova, year: number): Compared => {
  const had = baseline(maw, year)
  if (had.length === 0) return { outcome: "noBaseline", lost: [] }
  if (rova.kind === "unknown") return { outcome: "unknownAtRova", lost: had }
  if (rova.kind === "elsewhere") return { outcome: "elsewhereAtRova", lost: had }
  const has = typesWithin(rova.days, `${year}-01-01`, `${year}-12-31`)
  const lost = Arr.filter(had, (k) => !Arr.contains(has, k))
  return { outcome: has.length === 0 ? "emptyAtRova" : lost.length > 0 ? "loseType" : "complete", lost }
}

/** A home drawn but not compared: no address drawn, or MijnAfvalwijzer does not know it. */
export type Miss = "drawEmpty" | "notAtMaw" | "unitMissing"

export type Home = Compared | { readonly miss: Miss }

export interface Tally {
  readonly drawn: number
  /** Homes with regular days at MijnAfvalwijzer in the baseline: the ones compared. */
  readonly baseline: number
  readonly outcomes: Readonly<Record<string, number>>
  /** Per type, how many baseline homes lost it at ROVA (`emptyAtRova` and `loseType` homes; not the unknown ones). */
  readonly lostTypes: Readonly<Record<string, number>>
  /** How many baseline homes known at ROVA lost how many types: `{ "0": 27, "1": 2, "3": 1 }`. */
  readonly lostPerHome: Readonly<Record<string, number>>
}

const bump = (record: Readonly<Record<string, number>>, key: string): Readonly<Record<string, number>> => ({
  ...record,
  [key]: (record[key] ?? 0) + 1
})

export const tally = (homes: ReadonlyArray<Home>): Tally =>
  Arr.reduce(homes, { drawn: 0, baseline: 0, outcomes: {}, lostTypes: {}, lostPerHome: {} } as Tally, (t, home) => {
    if ("miss" in home) return { ...t, drawn: t.drawn + 1, outcomes: bump(t.outcomes, home.miss) }
    const compared = home.outcome !== "noBaseline"
    const known = home.outcome === "complete" || home.outcome === "loseType" || home.outcome === "emptyAtRova"
    return {
      drawn: t.drawn + 1,
      baseline: t.baseline + (compared ? 1 : 0),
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
 * - `noBaseline`: fewer than {@link MIN_BASELINE} homes with baseline days. Nothing to compare with: never a pass.
 * - `gaps`: a baseline home known at ROVA without a day, or that lost a type, or that ROVA does not know or places
 *   elsewhere. Leusden stays out; the counts go to the owner.
 * - `pass`: at least {@link MIN_BASELINE} baseline homes, every one known at ROVA with a day for each baseline type.
 */
export type Verdict = "noBaseline" | "gaps" | "pass"

export const verdict = (t: Tally): Verdict => {
  if (t.baseline < MIN_BASELINE) return "noBaseline"
  const bad = (t.outcomes["emptyAtRova"] ?? 0) + (t.outcomes["loseType"] ?? 0) + (t.outcomes["unknownAtRova"] ?? 0) +
    (t.outcomes["elsewhereAtRova"] ?? 0)
  return bad > 0 ? "gaps" : "pass"
}
