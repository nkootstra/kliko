/**
 * A live test's redraw where many random homes have no kerbside schedule: when the night's own homes include none
 * with next year's days and none that fails the night, it draws one more random home at a time until one has them, up
 * to a cap of homes in all (the night's own included). The live test judges every home it draws like the others, and
 * a home that fails the night stops the redraw (the night fails anyway). Reaching the cap leaves the night red. Pure: each
 * provider passes its own `judge` and caps (Irado's `test/redraw.ts`, MijnAfvalwijzer's `test/redraw.ts`). Never an address.
 */
import * as Effect from "effect/Effect"

/** Why the redraw stopped: a home with next year's days, the cap, or a home that fails the night. */
export type Stop = "found" | "cap" | "unfaithful"

/** What one home means for the redraw: stop (`found`, `unfaithful`) or draw `again`. */
export type Judge<H> = (home: H) => Exclude<Stop, "cap"> | "again"

/** The homes drawn, in order, and why it stopped. */
export interface Redrawn<H> {
  readonly homes: ReadonlyArray<H>
  readonly stop: Stop
}

/** Draws with `next`, one home after another, until `judge` says stop or `most` homes are drawn. */
export const untilFound = <H, E, R>(next: Effect.Effect<H, E, R>, most: number, judge: Judge<H>): Effect.Effect<Redrawn<H>, E, R> => {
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
export const needed = <H>(first: ReadonlyArray<H>, judge: Judge<H>): boolean => first.every((home) => judge(home) === "again")

/** How many homes the redraw may add after a night's `drawn` homes under `cap`: none without a cap. */
export const room = (cap: number | undefined, drawn: number): number => Math.max(0, (cap ?? 0) - drawn)

/**
 * The redraw for a night's own homes, as a live test runs it: none (`undefined`) without a cap or unless it is
 * {@link needed}, else {@link untilFound} with the {@link room} left under the cap. A redraw that stops at the cap has
 * found no home with next year's days, so the night stays red.
 */
export const forNight = <H, E, R>(
  cap: number | undefined,
  first: ReadonlyArray<H>,
  next: Effect.Effect<H, E, R>,
  judge: Judge<H>
): Effect.Effect<Redrawn<H> | undefined, E, R> => {
  const left = needed(first, judge) ? room(cap, first.length) : 0
  return left === 0 ? Effect.succeed(undefined) : untilFound(next, left, judge)
}
