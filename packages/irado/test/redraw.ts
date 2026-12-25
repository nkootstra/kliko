/**
 * The live test's redraw for a municipality where many homes have an empty Irado calendar: when the night's random
 * homes include none with next year's days, it draws one more random home at a time until one has them, up to a hard
 * cap. Every home drawn is compared with Irado's page like any other; reaching the cap fails the night, and so does a
 * home that breaks a rule (the redraw stops there, since the night fails anyway). Pure, so it is unit-tested apart
 * from the site (`redraw.test.ts`). Never an address.
 *
 * Capelle aan den IJssel (0502): 5 of 90 random homes had next year's days on 24 December 2026 (`VERIFICATION.md`).
 * At that share, 80 homes in all (the night's sample included) miss every home with days on about 1 night in 100
 * ((85/90)^80 ≈ 0.010), the same 1% a night BurgerPortaal's empty-share check allows itself; 60 would miss about 3
 * in 100. Each home asks PDOK about 3 times (2 draws, 1 lookup) and Irado about 3 times (the API once, its page
 * twice), 3 seconds apart: about 19 homes a night on average at the nightly 6 (about 110 requests in all), at most
 * 80 (about 480, half of them to Irado), more only where PDOK's cells come back empty. At a share of 3 in 100 the cap
 * would miss about 9 nights in 100, at 2 in 100 about 20: a run of red nights means the share fell, not bad luck.
 *
 * Vlaardingen (0622): 29 of 67 random homes had next year's days in VERIFICATION.md's runs (14 of 30, 13 of 29, 2 of 8)
 * and 13 of 30 on 25 December 2026, when the nightly 6 had none (all 6 agreed with Irado's page). At that share the
 * nightly 6 miss on about 1 night in 30 ((38/67)^6 ≈ 0.033), the nightly runs' lower share (25 of 66) about 1 in 17.
 * A cap of 12 homes in all misses about 1 night in 900 ((38/67)^12 ≈ 0.0011), 3 in 1,000 at 25 of 66: at most 6 homes
 * more, about 36 requests, on the few nights that need them.
 */
import * as Effect from "effect/Effect"

/** The most random homes per night, the night's sample included, where the redraw applies; nowhere else. */
export const CAP: Readonly<Record<string, number>> = { "0502": 80, "0622": 12 }

/** One home as the redraw sees it: the live test's outcome, and whether it kept every rule the night checks. */
export interface Home {
  readonly outcome: string
  /** Same days and streams as the website, no empty calendar the website fills, no unmapped stream. */
  readonly faithful: boolean
}

/** Why the redraw stopped: a home with next year's days, the cap, or a home that fails the night. */
export type Stop = "found" | "cap" | "unfaithful"

/** Outcomes that fail the night whatever else is drawn. An outage (`failed:`) is one: never an empty calendar. */
const FAILING = ["siteFindsKlikoMisses", "elsewhere", "thisYearOnly"]

/** What one home means for the redraw. */
export const judge = (home: Home): Stop | "again" =>
  !home.faithful || home.outcome.startsWith("failed:") || FAILING.includes(home.outcome)
    ? "unfaithful"
    : home.outcome === "nextYear"
    ? "found"
    : "again"

/** The homes drawn, in order, and why it stopped. */
export interface Redrawn<H extends Home = Home> {
  readonly homes: ReadonlyArray<H>
  readonly stop: Stop
}

/** Draws with `next`, one home after another, until {@link judge} says stop or `most` homes are drawn. */
export const untilFound = <H extends Home, E, R>(next: Effect.Effect<H, E, R>, most: number): Effect.Effect<Redrawn<H>, E, R> => {
  const loop = (homes: ReadonlyArray<H>): Effect.Effect<Redrawn<H>, E, R> =>
    homes.length >= most
      ? Effect.succeed({ homes, stop: "cap" as const })
      : Effect.flatMap(next, (home) => {
        const verdict = judge(home)
        return verdict === "again" ? loop([...homes, home]) : Effect.succeed({ homes: [...homes, home], stop: verdict })
      })
  return loop([])
}

/** Whether the night's own homes call for the redraw: none with next year's days, and none that already fails the night. */
export const needed = (first: ReadonlyArray<Home>): boolean => first.every((home) => judge(home) === "again")

/** How many homes the redraw may add after a night's `drawn` homes in `code`: none where it does not apply. */
export const room = (code: string, drawn: number): number => Math.max(0, (CAP[code] ?? 0) - drawn)

/**
 * The redraw for a night's own homes in `code`, as the live test runs it: none (`undefined`) unless it applies there
 * and is {@link needed}, else {@link untilFound} with the {@link room} left under the cap. A redraw that stops at the
 * cap has found no home with next year's days, so the night stays red.
 */
export const forNight = <H extends Home, E, R>(
  code: string,
  first: ReadonlyArray<H>,
  next: Effect.Effect<H, E, R>
): Effect.Effect<Redrawn<H> | undefined, E, R> => {
  const left = needed(first) ? room(code, first.length) : 0
  return left === 0 ? Effect.succeed(undefined) : untilFound(next, left)
}
