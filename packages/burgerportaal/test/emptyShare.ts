/**
 * The live test's bound on homes with no days at all, per collector, municipality and stratum. Such a home is answered
 * "unavailable", never "no pickups" (`emptyCalendar: "Unproven"`); without a bound, any share of them would pass the
 * nightly check unseen.
 *
 * Counted against it: `emptyOnBoth` (no days in Kliko or on the portal) and `emptyUnreadable` (no days, against a
 * printed calendar). `emptyInKlikoOnly` (the portal has days, Kliko none) stays a failure everywhere, as before.
 *
 * Two checks, both binomial at the share the owner accepted plus a stated margin (`upper`):
 * - per collector and stratum, over the night (`nightAllowed`), asserted on every run: the empty homes summed over its
 *   municipalities, against the sum of their binomials (Poisson-binomial). At the nightly sample (6 random homes, 2
 *   units) it fails when every random home of RMN, BAT, Breda or BAR-Afvalbeheer is empty. It does not see one
 *   municipality whose every home is empty, even with all its other municipalities at none; Assen, one municipality,
 *   passes even with every home empty, as does Leiden, and a doubled share is not seen;
 * - per cell (one municipality and stratum, `cellWithin`), asserted on every run, at every sample size (the owner's
 *   decision of 18 December 2026). At the nightly sample it has teeth only where it allows fewer than the 6 random
 *   homes sampled: the nine municipalities whose admission recorded at most 3 of 30 random homes empty (4 or 5 of 6
 *   allowed; `NIGHTLY_TEETH`), so one of them with every random home empty fails the night. Every other cell allows all
 *   6 random homes or both units nightly. A cell the table does not record allows none at any size; a cell the owner
 *   accepted unproven (`UNPROVEN`) is reported only.
 * Each check may go red on a healthy night with a chance of at most `ALPHA`: the night's 1% shared over every check the
 * table makes.
 *
 * Every collector, municipality or stratum not listed here allows none. One the owner accepted unproven, with no share
 * recorded, is listed as `UNPROVEN`: reported in its counts line, never asserted, and left out of its collector's sum.
 */

/** Homes the live test samples per unit stratum: a third of `KLIKO_LIVE_SAMPLES`, rounded up (2 nightly, 10 to admit). */
export const unitSamples = (samples: number): number => Math.ceil(samples / 3)

/** The live test's strata, as it names them. */
export const RANDOM = "random homes"
export const LETTER = "units with a letter"
export const ADDITION = "units with an addition"
export const BOTH = "units with a letter and an addition"

export type Stratum = typeof RANDOM | typeof LETTER | typeof ADDITION | typeof BOTH

/** A recorded admission share: `empty` of `of` sampled homes had no days at all. */
export interface Share {
  readonly empty: number
  readonly of: number
}

const share = (empty: number, of: number): Share => ({ empty, of })

/** A stratum the owner accepted unproven: no share was recorded, so it is reported only, never asserted or summed. */
export const UNPROVEN = null

/**
 * The margin over each recorded share: 3 homes in 30 (10 points), added to the share before the binomial (`upper`). A
 * share from 30 or 10 sampled homes is itself an estimate; the binomial covers the nightly sample's own chance.
 */
export const MARGIN_PER_30 = 3

/**
 * Each admission's empty homes, from the run the owner accepted, as VERIFICATION.md records them (its tables per
 * municipality and stratum). A stratum the run skipped is left out, so it allows none, unless the owner accepted it
 * unproven (`UNPROVEN`).
 */
export const EMPTY_ACCEPTED: Readonly<Record<string, Readonly<Record<string, Readonly<Partial<Record<Stratum, Share | typeof UNPROVEN>>>>>>> = {
  // RMN, run 1 (random homes) and runs 2 and 3 (units); IJsselstein at its higher random sample (7, then 5); its units
  // with an addition were skipped (6 addresses with a postcode) and accepted unproven by the owner. "RMN", "No days on
  // either side", "Two strata not proven, accepted by the owner".
  rmn: {
    "0308": { [RANDOM]: share(3, 30), [LETTER]: share(4, 10), [ADDITION]: share(7, 10), [BOTH]: share(2, 10) },
    "0312": { [RANDOM]: share(4, 30), [LETTER]: share(4, 10), [ADDITION]: share(5, 10), [BOTH]: share(10, 10) },
    "0353": { [RANDOM]: share(7, 30), [LETTER]: share(5, 10), [ADDITION]: UNPROVEN, [BOTH]: share(10, 10) },
    "0356": { [RANDOM]: share(7, 30), [LETTER]: share(7, 10), [ADDITION]: share(2, 10), [BOTH]: share(0, 10) },
    "0342": { [RANDOM]: share(6, 30), [LETTER]: share(3, 10), [ADDITION]: share(7, 10), [BOTH]: share(6, 10) },
    "0355": { [RANDOM]: share(1, 30), [LETTER]: share(0, 10), [ADDITION]: share(1, 10), [BOTH]: share(9, 10) },
    "0321": { [RANDOM]: share(0, 30), [LETTER]: share(0, 10), [ADDITION]: share(0, 10), [BOTH]: share(0, 10) }
  },
  // "Gemeente Assen", "Admission run".
  "gemeente-assen": {
    "0106": { [RANDOM]: share(7, 30), [LETTER]: share(4, 10), [ADDITION]: share(7, 10), [BOTH]: share(5, 10) }
  },
  // "BAT": Tilburg's and Oisterwijk's runs had none (flats with Christmas trees only are not empty); "Goirle (0785)".
  bat: {
    "0855": { [RANDOM]: share(0, 30), [LETTER]: share(0, 10), [ADDITION]: share(0, 10), [BOTH]: share(0, 10) },
    "0824": { [RANDOM]: share(0, 30), [LETTER]: share(0, 10), [ADDITION]: share(0, 10), [BOTH]: share(0, 10) },
    "0785": { [RANDOM]: share(0, 30), [LETTER]: share(1, 10), [ADDITION]: share(0, 10), [BOTH]: share(1, 10) }
  },
  // "Gemeente Breda", "Admission run": Breda, Altena, Moerdijk.
  "gemeente-breda": {
    "0758": { [RANDOM]: share(15, 30), [LETTER]: share(6, 10), [ADDITION]: share(9, 10), [BOTH]: share(10, 10) },
    "1959": { [RANDOM]: share(1, 30), [LETTER]: share(3, 10), [ADDITION]: share(4, 10), [BOTH]: share(9, 10) },
    "1709": { [RANDOM]: share(0, 30), [LETTER]: share(0, 10), [ADDITION]: share(0, 10), [BOTH]: share(0, 10) }
  },
  // "BAR-Afvalbeheer", "Admission run": Barendrecht, Ridderkerk; Albrandswaard from the run the owner accepted, under
  // the SDK's rule for units written two ways (seed 941629687), not the earlier rerun.
  "bar-afvalbeheer": {
    "0489": { [RANDOM]: share(0, 30), [LETTER]: share(0, 10), [ADDITION]: share(0, 10), [BOTH]: share(2, 10) },
    "0597": { [RANDOM]: share(5, 30), [LETTER]: share(6, 10), [ADDITION]: share(10, 10), [BOTH]: share(10, 10) },
    "0613": { [RANDOM]: share(6, 30), [LETTER]: share(9, 10), [ADDITION]: share(10, 10), [BOTH]: share(10, 10) }
  },
  // Nijkerk, not yet admitted: the owner accepted units with an addition with no days (18 December 2026), at the
  // first run's share until its admission run records its own. "Gemeente Nijkerk".
  "gemeente-nijkerk": {
    "0267": { [ADDITION]: share(3, 10) }
  },
  // Leiden: its run had no empty home, but these homes list only their Christmas-tree day, and nothing once it has
  // passed. The owner accepted the run's tree-only shares as empty (28 December 2026). "Gemeente Leiden", "Tree-only homes".
  "gemeente-leiden": {
    "0546": { [RANDOM]: share(23, 30), [LETTER]: share(8, 10), [ADDITION]: share(6, 6), [BOTH]: share(10, 10) }
  }
}

export type Table = typeof EMPTY_ACCEPTED

/** The share a check allows for: the recorded share plus the margin, never above 1. */
export const upper = (recorded: Share): number => Math.min(1, recorded.empty / recorded.of + MARGIN_PER_30 / 30)

/** The night's chance of going red with every share as recorded: at most 1 in 100. */
export const NIGHT_FALSE_RED = 0.01

const sharesOf = (table: Table) =>
  Object.entries(table).flatMap(([collector, municipalities]) =>
    Object.entries(municipalities).flatMap(([municipality, strata]) =>
      Object.entries(strata).flatMap(([stratum, recorded]) =>
        recorded === UNPROVEN || recorded === undefined ? [] : [{ collector, municipality, stratum, recorded }])))

/**
 * Every cell the table records a share for (one municipality and stratum), and every collector and stratum it sums
 * over. A cell accepted unproven is neither.
 */
export const checksOf = (table: Table) => {
  const cells = sharesOf(table)
  const groups = cells
    .filter((c, i) => cells.findIndex((d) => d.collector === c.collector && d.stratum === c.stratum) === i)
    .map(({ collector, stratum }) => ({ collector, stratum }))
  return { cells, groups }
}

/** Each check's chance of a false red: the night's share spread evenly over every check the table makes. */
export const alphaOf = (table: Table): number => {
  const { cells, groups } = checksOf(table)
  return NIGHT_FALSE_RED / (cells.length + groups.length)
}

export const ALPHA = alphaOf(EMPTY_ACCEPTED)

/**
 * The cells whose own bound has teeth at the nightly sample (6 random homes): each allows 4 or 5 of them empty, so a
 * night with every random home empty there fails. Every unit cell allows both its units, and every other random cell
 * all 6.
 */
export const NIGHTLY_TEETH: ReadonlyArray<string> = ["rmn 0308", "rmn 0355", "rmn 0321", "bat 0855", "bat 0824", "bat 0785", "gemeente-breda 1709", "gemeente-breda 1959", "bar-afvalbeheer 0489"]

/** The binomial's probabilities of 0 … n empty homes of n, each empty with chance p. */
export const binomial = (n: number, p: number): ReadonlyArray<number> => {
  const choose = (k: number) => Array.from({ length: k }, (_, i) => (n - i) / (i + 1)).reduce((a, b) => a * b, 1)
  return Array.from({ length: n + 1 }, (_, k) => choose(k) * p ** k * (1 - p) ** (n - k))
}

/** The distribution of a sum of independent counts. */
export const convolve = (a: ReadonlyArray<number>, b: ReadonlyArray<number>): ReadonlyArray<number> =>
  Array.from({ length: a.length + b.length - 1 }, (_, k) =>
    a.reduce((sum, x, i) => (k - i >= 0 && k - i < b.length ? sum + x * (b[k - i] ?? 0) : sum), 0))

/** The chance of more than k. */
export const above = (dist: ReadonlyArray<number>, k: number): number => dist.slice(k + 1).reduce((a, b) => a + b, 0)

/** The fewest k whose chance of being exceeded is at most alpha. */
export const fewestWithin = (dist: ReadonlyArray<number>, alpha: number): number => {
  const k = dist.findIndex((_, i) => above(dist, i) <= alpha)
  return k === -1 ? dist.length - 1 : k
}

const entryOf = (table: Table, collector: string, municipality: string, stratum: string): Share | typeof UNPROVEN | undefined =>
  table[collector]?.[municipality]?.[stratum as Stratum]

const recordedOf = (table: Table, collector: string, municipality: string, stratum: string): Share | undefined => {
  const entry = entryOf(table, collector, municipality, stratum)
  return entry === UNPROVEN ? undefined : entry
}

/** Whether the table records a share for this municipality and stratum. */
export const isRecorded = (table: Table, collector: string, municipality: string, stratum: string): boolean =>
  recordedOf(table, collector, municipality, stratum) !== undefined

/** Whether the owner accepted this municipality and stratum unproven: reported only, never asserted or summed. */
export const isUnproven = (table: Table, collector: string, municipality: string, stratum: string): boolean =>
  entryOf(table, collector, municipality, stratum) === UNPROVEN

/** One municipality's chance distribution of empty homes among `tried`: none where no share is recorded. */
const cellDistribution = (table: Table, collector: string, municipality: string, stratum: string, tried: number) => {
  const recorded = recordedOf(table, collector, municipality, stratum)
  return binomial(tried, recorded === undefined ? 0 : upper(recorded))
}

/**
 * How many of `tried` homes in one municipality and stratum may have no days: the fewest whose chance of being
 * exceeded, at the recorded share plus the margin, is at most `alpha`. None where no share is recorded (a cell accepted
 * unproven is never asserted: `isUnproven`).
 */
export const emptyAllowed = (
  table: Table,
  collector: string,
  municipality: string,
  stratum: string,
  tried: number,
  alpha: number = ALPHA
): number =>
  recordedOf(table, collector, municipality, stratum) === undefined
    ? 0
    : fewestWithin(cellDistribution(table, collector, municipality, stratum, tried), alpha)

/** One municipality's sample in one stratum tonight, counts only. */
export interface Row {
  readonly municipality: string
  readonly tried: number
}

/**
 * How many homes with no days a collector may have in one stratum tonight, summed over its municipalities' rows: the
 * fewest whose chance of being exceeded, under the sum of their binomials, is at most `alpha`. A municipality with no
 * share recorded adds none; one accepted unproven is left out of the rows and of the empty homes summed.
 */
export const nightAllowed = (
  table: Table,
  collector: string,
  stratum: string,
  rows: ReadonlyArray<Row>,
  alpha: number = ALPHA
): number =>
  fewestWithin(
    rows.reduce<ReadonlyArray<number>>(
      (dist, row) => convolve(dist, cellDistribution(table, collector, row.municipality, stratum, row.tried)),
      [1]
    ),
    alpha
  )

/**
 * Whether one municipality's sample in one stratum is within its cell's own bound, at any sample size: at most
 * `emptyAllowed` homes with no days. A cell the owner accepted unproven always is (reported only).
 */
export const cellWithin = (
  table: Table,
  collector: string,
  municipality: string,
  stratum: string,
  tried: number,
  empty: number,
  alpha: number = ALPHA
): boolean => isUnproven(table, collector, municipality, stratum) || empty <= emptyAllowed(table, collector, municipality, stratum, tried, alpha)

/**
 * The live test's whole decision for one municipality's sample in one stratum (`withinEmpty` only asserts it): none when
 * it is within its cell's bound (`cellWithin`), at any sample size, otherwise the failure message, counts only.
 */
export const cellVerdict = (
  table: Table,
  collector: string,
  municipality: string,
  stratum: string,
  tally: { readonly tried: number; readonly empty: number }
): string | undefined =>
  cellWithin(table, collector, municipality, stratum, tally.tried, tally.empty)
    ? undefined
    : `at most ${emptyAllowed(table, collector, municipality, stratum, tally.tried)} of ${tally.tried} homes here have no days (${stratum}): ${tally.empty}`
