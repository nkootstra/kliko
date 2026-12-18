/**
 * The judgements behind the live test's Nissewaard watch, pure so they are
 * unit-tested apart from Reinis (`watches.test.ts`). Counts in, counts out:
 * never an address.
 *
 * Nissewaard is left out because Reinis had published 2027 for only some of
 * its homes (`NISSEWAARD` in `Registry.ts`): the watch is due only when no
 * sampled home still waits, and a clean four is rechecked at 30 fresh homes.
 */
import { PublicationWatch } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"

/**
 * The year Nissewaard waits for. Fixed, never "next year" from the date: after 1 January a home still waiting
 * would otherwise read as waiting for 2028, and one with days in January 2027 as published.
 */
export const NISSEWAARD_YEAR = 2027

/**
 * One home: `published` (a regular pickup after January of the year), `waiting` (regular pickups, none that late),
 * `noRounds` (no regular pickup at all), `noData` (Reinis has no published day and does not say there are no
 * rounds: Kliko says it cannot read the calendar), `notFound`, or a failure by tag.
 */
export type Home = "published" | "waiting" | "noRounds" | "noData" | "notFound" | `failed:${string}` | `flaky:${string}`

/**
 * A home from the mapped pickups Kliko shows (`key` is `PickupType.key`). Only a pickup on or after 1 February of the
 * year counts, as the shared December reach does: Reinis published some homes only through 9 January 2027. The
 * Christmas-tree round never counts: the homes left waiting on 15 December 2026 had only that round in 2027.
 */
export const judgeDays = (regular: ReadonlyArray<{ readonly date: string; readonly key: string }>, year: number): Home =>
  regular.length === 0
    ? "noRounds"
    : Arr.some(regular, (p) => p.key !== "TREE" && p.date >= `${year}-02-01`)
    ? "published"
    : "waiting"

/** A sample's tally, in the shape `LiveSample.recheckSample` combines: `nextYear` published, `thisYearOnly` waiting. */
export type Tally = {
  readonly tried: number
  readonly nextYear: number
  readonly thisYearOnly: number
  readonly noRounds: number
  readonly noData: number
  readonly notFound: number
  readonly failed: ReadonlyArray<string>
  readonly flaky: ReadonlyArray<string>
}

export const tally = (homes: ReadonlyArray<Home>): Tally => {
  const n = (home: Home) => Arr.filter(homes, (h) => h === home).length
  return {
    tried: homes.length,
    nextYear: n("published"),
    thisYearOnly: n("waiting"),
    noRounds: n("noRounds"),
    noData: n("noData"),
    notFound: n("notFound"),
    failed: Arr.filter(homes, (h) => h.startsWith("failed:")),
    flaky: Arr.filter(homes, (h) => h.startsWith("flaky:"))
  }
}

/**
 * Each home's judgement, before `everyHome` (what `PublicationWatch.recheckIfDue` counts toward its 30). A home with
 * no rounds, no data, not found, or answered only on a second try judges nothing.
 */
export const homeCounts = (t: Tally): PublicationWatch.Counts => ({
  asked: t.tried,
  published: t.nextYear,
  notYet: t.thisYearOnly,
  unjudged: t.noRounds + t.noData + t.notFound + t.flaky.length,
  failed: t.failed
})

/** The watch's counts: due only when every judged home is published and nothing failed (`PublicationWatch.everyHome`). */
export const counts = (t: Tally): PublicationWatch.Counts => PublicationWatch.everyHome(homeCounts(t))
