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
export type Home = "published" | "waiting" | "noRounds" | "noData" | "notFound" | `failed:${string}`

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

/**
 * From this day a home Reinis has no published day for (`noData`) waits too. On 15–18 December 2026 some Nissewaard
 * homes were published only through 9 January 2027 (the earliest end seen), or had only the Christmas-tree round:
 * from the day after, those homes have no published day left and answer `noData`, not "waiting". Judged as nothing,
 * they would leave the published homes alone and make the watch due every night. Before this day `noData` judges
 * nothing (2 of 30 homes on 18 December, as in Voorne aan Zee); from it, it holds the watch at "not yet", which may
 * keep it there for homes that never have data (the 30-home survey on its date still decides).
 */
export const NO_DATA_WAITS_FROM = `${NISSEWAARD_YEAR}-01-10`

/** A home Kliko answers with "calendar: no collection data", on `today`. */
export const noData = (today: string): Home => (today >= NO_DATA_WAITS_FROM ? "waiting" : "noData")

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

/**
 * A sample's tally from each home's last answer, and `flaky` the homes whose first try failed and second answered
 * (`CoreTesting.flakyOf`): such a home counts by that answer, like any other.
 */
export const tally = (homes: ReadonlyArray<Home>, flaky: ReadonlyArray<string> = []): Tally => {
  const n = (home: Home) => Arr.filter(homes, (h) => h === home).length
  return {
    tried: homes.length,
    nextYear: n("published"),
    thisYearOnly: n("waiting"),
    noRounds: n("noRounds"),
    noData: n("noData"),
    notFound: n("notFound"),
    failed: Arr.filter(homes, (h) => h.startsWith("failed:")),
    flaky
  }
}

/**
 * Each home's judgement, before `everyHome` (what `PublicationWatch.recheckIfDue` counts toward its 30). A home with
 * no rounds, no data or not found judges nothing; one answered only on a second try is judged by that answer.
 */
export const homeCounts = (t: Tally): PublicationWatch.Counts => ({
  asked: t.tried,
  published: t.nextYear,
  notYet: t.thisYearOnly,
  unjudged: t.noRounds + t.noData + t.notFound,
  failed: t.failed
})

/** The watch's counts: due only when every judged home is published and nothing failed (`PublicationWatch.everyHome`). */
export const counts = (t: Tally): PublicationWatch.Counts => PublicationWatch.everyHome(homeCounts(t))
