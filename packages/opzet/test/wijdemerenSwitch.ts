/**
 * The judgement behind the opt-in Wijdemeren switch check (`live-wijdemeren.test.ts`), pure so it is unit-tested
 * apart from PDOK and GAD (`wijdemerenSwitch.test.ts`). Counts in, counts out: never an address.
 *
 * Wijdemeren (1696) joins Hilversum (0402) on 1 January 2027. #332 (refuse cached 1696 postcodes) and then #158 (drop
 * 1696 from GAD's served list) may only deploy once every source Kliko routes by says 0402 for former Wijdemeren homes:
 * PDOK's address documents (`type:adres`, what the live samplers draw), PDOK's postcode documents (`type:postcode`,
 * what the locator routes by) and GAD's own `gemeenteId` (what Opzet's lookup accepts against `served`).
 */
import * as Arr from "effect/Array"

/** The two codes: the retired one and the one that stays. */
export const OLD = "1696"
export const NEW = "0402"

/** One home, as each source placed it. `postcode` holds the postcode document's codes, sorted. */
export interface Placed {
  readonly address: string
  readonly postcode: ReadonlyArray<string>
  /**
   * GAD's `gemeenteId` as a 4-digit code (several units at the number with different codes: joined with `+`, sorted),
   * or `none` (no id given) or `notFound` (GAD does not know the address).
   */
  readonly gad: string
}

/** `repeat`: an address drawn before in this run, never asked or counted twice. */
export type Home = Placed | { readonly miss: "drawEmpty" | "repeat" | "notAQuery" }

export interface Tally {
  readonly drawn: number
  /** Homes placed by all three sources. */
  readonly homes: number
  readonly address: Readonly<Record<string, number>>
  readonly postcode: Readonly<Record<string, number>>
  readonly gad: Readonly<Record<string, number>>
  readonly misses: Readonly<Record<string, number>>
}

const bump = (record: Readonly<Record<string, number>>, key: string): Readonly<Record<string, number>> => ({
  ...record,
  [key]: (record[key] ?? 0) + 1
})

export const tally = (homes: ReadonlyArray<Home>): Tally =>
  Arr.reduce(homes, { drawn: 0, homes: 0, address: {}, postcode: {}, gad: {}, misses: {} } as Tally, (t, home) =>
    "miss" in home
      ? { ...t, drawn: t.drawn + 1, misses: bump(t.misses, home.miss) }
      : {
        ...t,
        drawn: t.drawn + 1,
        homes: t.homes + 1,
        address: bump(t.address, home.address),
        postcode: bump(t.postcode, home.postcode.length === 0 ? "none" : home.postcode.join("+")),
        gad: bump(t.gad, home.gad)
      })

/** Homes every source must place before "moved" can be said: 30, as every live admission. */
export const MIN_HOMES = 30

/** Draws at most, so the check is bounded: misses included. */
export const MAX_DRAWS = 60

/**
 * - `moved`: at least {@link MIN_HOMES} homes, every one 0402 in both PDOK document types and at GAD, and the check
 *   ran to the end. The only outcome that lets #332 and #158 go ahead.
 * - `notMoved`: any source still says 1696 for any home, or PDOK still has address documents under 1696 at all
 *   (`oldHolds` > 0). Evidence, even from a check that stopped early.
 * - `cannotJudge`: anything else: the check stopped (a refusal, an outage), too few homes, nothing ran, or a home
 *   placed elsewhere, without a GAD code or unknown at GAD (none of which proves the move).
 */
export type Verdict = "moved" | "notMoved" | "cannotJudge"

/**
 * `oldHolds` is PDOK's count of address documents under 1696, asked once. Before the move it should equal the towns'
 * holds summed (the town list is complete: compare both in the report); after the move it should be 0. Any address
 * still under 1696 is evidence the move is not finished, whichever town it is in, so `moved` needs it to be 0.
 */
export const verdict = (t: Tally, stopped: boolean, oldHolds: number): Verdict => {
  const withOld = (record: Readonly<Record<string, number>>) =>
    Arr.reduce(Object.entries(record), 0, (n, [codes, count]) => n + (codes.split("+").includes(OLD) ? count : 0))
  const old = withOld(t.address) + withOld(t.postcode) + withOld(t.gad)
  if (old > 0 || oldHolds > 0) return "notMoved"
  const allNew = t.homes > 0 && (t.address[NEW] ?? 0) === t.homes && (t.postcode[NEW] ?? 0) === t.homes && (t.gad[NEW] ?? 0) === t.homes
  return !stopped && t.homes >= MIN_HOMES && allNew ? "moved" : "cannotJudge"
}

/** GAD's `gemeenteId` (a number: `402`) as a 4-digit code, `none` without one. */
export const gadCode = (gemeenteId: number | null | undefined): string =>
  gemeenteId === undefined || gemeenteId === null ? "none" : String(gemeenteId).padStart(4, "0")

/**
 * Former Wijdemeren's towns (BAG woonplaatsen), drawn by town so the check samples the same homes before and after
 * the move, whichever code PDOK gives them. A town PDOK no longer knows shows as `holds: 0` in the report.
 */
export const TOWNS: Arr.NonEmptyReadonlyArray<string> = [
  "Loosdrecht",
  "Kortenhoef",
  "'s-Graveland",
  "Ankeveen",
  "Nederhorst den Berg",
  "Breukeleveen"
]

/** The town a draw in [0, total) falls in, by the towns' address counts. */
export const townAt = (holds: ReadonlyArray<number>, draw: number): number => {
  const index = Arr.findFirstIndex(Arr.scan(holds, 0, (sum, n) => sum + n).slice(1), (upTo) => draw < upTo)
  return index._tag === "Some" ? index.value : holds.length - 1
}
