/**
 * The live test's bound on homes with no days at all: per collector, municipality and stratum, the share the owner
 * accepted in that municipality's admission run (VERIFICATION.md), plus a stated margin. Such a home is answered
 * "unavailable", never "no pickups" (`emptyCalendar: "Unproven"`); without a bound, any share of them would pass the
 * nightly check unseen.
 *
 * Counted against it: `emptyOnBoth` (no days in Kliko or on the portal) and `emptyUnreadable` (no days, against a
 * printed calendar). `emptyInKlikoOnly` (the portal has days, Kliko none) stays a failure everywhere, as before.
 *
 * Every collector, municipality or stratum not listed here allows none.
 */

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

/**
 * The margin over each recorded share: 3 homes in 30 (10 points). A share from 30 or 10 sampled homes is itself an
 * estimate; the margin keeps a nightly sample of 6 homes, or 2 units, that draws one more empty home than the
 * admission did from failing a healthy night, while a share that grows by more still fails.
 */
export const MARGIN_PER_30 = 3

/**
 * Each admission run's empty homes, as VERIFICATION.md records them (its tables per municipality and stratum). A
 * stratum the run skipped is left out, so it allows none.
 */
export const EMPTY_ACCEPTED: Readonly<Record<string, Readonly<Record<string, Readonly<Partial<Record<Stratum, Share>>>>>>> = {
  // RMN, run 1 (random homes) and runs 2 and 3 (units); IJsselstein at its higher random sample (7, then 5); its units
  // with an addition were skipped (6 addresses with a postcode). "RMN", "No days on either side".
  rmn: {
    "0308": { [RANDOM]: share(3, 30), [LETTER]: share(4, 10), [ADDITION]: share(7, 10), [BOTH]: share(2, 10) },
    "0312": { [RANDOM]: share(4, 30), [LETTER]: share(4, 10), [ADDITION]: share(5, 10), [BOTH]: share(10, 10) },
    "0353": { [RANDOM]: share(7, 30), [LETTER]: share(5, 10), [BOTH]: share(10, 10) },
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
  // "BAR-Afvalbeheer", "Admission run": Barendrecht, Ridderkerk, and Albrandswaard's rerun.
  "bar-afvalbeheer": {
    "0489": { [RANDOM]: share(0, 30), [LETTER]: share(0, 10), [ADDITION]: share(0, 10), [BOTH]: share(2, 10) },
    "0597": { [RANDOM]: share(5, 30), [LETTER]: share(6, 10), [ADDITION]: share(10, 10), [BOTH]: share(10, 10) },
    "0613": { [RANDOM]: share(6, 30), [LETTER]: share(9, 10), [ADDITION]: share(10, 10), [BOTH]: share(10, 10) }
  },
  // Nijkerk, not yet admitted: the owner accepted units with an addition with no days (18 December 2026), at the
  // first run's share until its admission run records its own. "Gemeente Nijkerk".
  "gemeente-nijkerk": {
    "0267": { [ADDITION]: share(3, 10) }
  }
}

/**
 * How many of `tried` homes may have no days: the recorded share plus the margin, as homes per 30 rounded up (never
 * more than 30), then scaled to `tried` and rounded up. None where nothing is recorded.
 */
export const emptyAllowed = (
  table: typeof EMPTY_ACCEPTED,
  collector: string,
  municipality: string,
  stratum: string,
  tried: number
): number => {
  const recorded = table[collector]?.[municipality]?.[stratum as Stratum]
  if (recorded === undefined) return 0
  const perThirty = Math.min(30, Math.ceil((30 * recorded.empty) / recorded.of) + MARGIN_PER_30)
  return Math.ceil((tried * perThirty) / 30)
}
