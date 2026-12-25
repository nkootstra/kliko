/**
 * The judgements behind the live test's GAD watch, pure so they are
 * unit-tested apart from GAD (`watches.test.ts`). Counts in, counts out:
 * never an address.
 */
import { PickupType } from "@kliko/core"
import { PublicationWatch } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Option from "effect/Option"
import type { Deployment } from "../src/index.ts"
import { OpzetPickupType } from "../src/index.ts"

/**
 * Types that are no regular kerbside collection of a home's own: a tree or branch round, a textile run, a drop-off
 * truck, and PreZero's "Inleveren citybin" in Arnhem, the one day a resident puts the old citybin out to be taken
 * away (Kliko shows it as something to put out; it never comes back, so it says nothing about next year). On
 * 25 December 2026 a home with no regular bin day whose only day at the door was that one read as "this year only".
 */
export const NOT_REGULAR: ReadonlyArray<string> = ["TREE", "BRANCHES", "TEXTILE", "MOBILE_DROP_OFF", "Inleveren citybin"]

/** How the watch sees one home, on top of the live test's own outcome. */
export type WatchOutcome = "nextYear" | "thisYearOnly" | "noSchedule" | "noScheduleLastYear" | "unknownAhead"

/**
 * One home for the watch, from the live test's judgement of its regular days (`base`):
 * - a stream no icon maps, dated past the bar, is "unknownAhead": next year may arrive under new icons,
 *   and those are never regular bins, so it would otherwise never read as published;
 * - a home with no pickups left is judged only when it had regular days last year (`hadLastYear`):
 *   its calendar ran out, so it is waiting for next year. A flat or office GAD never had a calendar
 *   for stays "noSchedule", which judges nothing.
 */
export const watchOutcome = (
  base: "nextYear" | "thisYearOnly" | "noSchedule",
  home: { readonly unknownAhead: boolean; readonly hadLastYear: boolean }
): WatchOutcome =>
  base === "nextYear" ? "nextYear" : home.unknownAhead ? "unknownAhead" : base === "noSchedule" && home.hadLastYear ? "noScheduleLastYear" : base

/** A stream as the deployment's API lists it. */
export interface RawStream {
  readonly id: number
  readonly title?: string | null | undefined
  readonly icon?: string | null | undefined
}

/**
 * Whether a raw year calendar holds a regular day: an entry of a stream the deployment's rules map to a
 * kerbside bin (not skipped, not unmapped, not a tree, branch, textile or drop-off round).
 */
export const hasRegularDay = (
  deployment: Pick<Deployment.Deployment, "icons" | "titles">,
  streams: ReadonlyArray<RawStream>,
  entries: ReadonlyArray<{ readonly afvalstroom_id: number }>
): boolean => {
  const regular = Arr.map(
    Arr.filter(streams, (st) =>
      Option.match(OpzetPickupType.fromStream({ id: st.id, title: st.title ?? "", icon: st.icon ?? null }, deployment.icons, deployment.titles), {
        onNone: () => false,
        onSome: (type) => !PickupType.isUnverified(type) && !Arr.contains(NOT_REGULAR, PickupType.key(type))
      })),
    (st) => st.id
  )
  return Arr.some(entries, (e) => Arr.contains(regular, e.afvalstroom_id))
}

/** The tally of one GAD sample, as the live test's `sample` counts it. */
export interface GadTally {
  readonly tried: number
  readonly nextYear: number
  readonly thisYearOnly: number
  readonly noSchedule: number
  readonly noScheduleLastYear: number
  readonly unknownAhead: number
  readonly missedPlain: number
  readonly missedSuffix: number
  readonly elsewhere: number
  readonly failed: ReadonlyArray<string>
  readonly differentDays: ReadonlyArray<string>
}

/**
 * Published: a home with a regular pickup past the bar (in December, after January of the missing year;
 * from then on, two weeks ahead), or an unmapped stream dated past it. Not yet: a home with this year only,
 * or one with no pickups left that had regular days last year. Unjudged: a home GAD never had a calendar
 * for, one it does not know, or one answered elsewhere. A failed lookup or a day Kliko shows differently is
 * a failure, never "not yet". No date enters: a calendar that runs out early (GAD's Friday routes end on
 * 19 December) is judged the same as one that runs out on the 31st.
 */
export const gadCounts = (tally: GadTally): PublicationWatch.Counts => ({
  asked: tally.tried,
  published: tally.nextYear + tally.unknownAhead,
  notYet: tally.thisYearOnly + tally.noScheduleLastYear,
  unjudged: tally.noSchedule + tally.missedPlain + tally.missedSuffix + tally.elsewhere,
  failed: [...tally.failed, ...Arr.map(tally.differentDays, () => "differentDays")]
})

/**
 * Municipalities left out because their deployment had published next year for only some homes (`partlyPublished`
 * in `Deployment.ts`), each watched by the live test until no sampled home is still waiting. The year is fixed, never
 * "next year" from the date: after 1 January a home still waiting has no pickups left (`noScheduleLastYear`), not
 * "this year only", and a watch that read the year from the date would call that published.
 */
export const PARTLY_PUBLISHED: ReadonlyArray<{ readonly deployment: string; readonly code: string; readonly year: number }> = [
  { deployment: "zrd", code: "0717", year: 2027 } // Veere: 4 of 28 homes this year only (17 December 2026)
]

/**
 * One partly published municipality's counts: GAD's judgement of each home (`gadCounts`), due only when every judged
 * home has next year (`PublicationWatch.everyHome`). Not yet: any home with this year only, or with no pickups left
 * after regular days last year.
 */
export const partlyCounts = (tally: GadTally): PublicationWatch.Counts => PublicationWatch.everyHome(gadCounts(tally))
