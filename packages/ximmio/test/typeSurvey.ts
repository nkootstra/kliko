/**
 * The judgements behind the opt-in type survey (`live-survey.test.ts`), pure so they are unit-tested apart from Ximmio
 * (`typeSurvey.test.ts`). Counts in, counts out: never an address.
 *
 * A home's regular types in October to December of the year before (`baseline`) are compared with its types from
 * 1 February of the surveyed year on (January is left out: a calendar published only through January is not a
 * year). That is how the ACV gaps of 23 December 2026 were found (`VERIFICATION.md`, "Where the 2027 gaps are"): a
 * home can keep some days and lose a type, which the nightly live test never sees.
 */
import * as Arr from "effect/Array"
import type * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"

/** Not a household's own bin, as in the live test: a home with only these has no kerbside collection of its own. */
export const NOT_REGULAR: ReadonlyArray<string> = ["TREE", "BRANCHES", "TEXTILE", "MOBILE_DROP_OFF"]

/** One type's days for a home: `key` is `PickupType.key`, `unverified` an unmapped type. */
export interface Days {
  readonly key: string
  readonly unverified: boolean
  readonly dates: ReadonlyArray<string>
}

/**
 * - `complete`: every baseline type has days in the year.
 * - `loseOne`: days in the year, but not for every baseline type.
 * - `none`: baseline types, no regular day in the year.
 * - `new`: no baseline, days in the year (or a collector that starts that year).
 * - `outside`: regular days, but only outside both windows (in January of the year, say).
 * - `treeOnly`: no regular day at all, a Christmas-tree round.
 * - `noSchedule`: no regular day at all.
 */
export type Outcome = "complete" | "loseOne" | "none" | "new" | "outside" | "treeOnly" | "noSchedule"

export interface Profile {
  readonly outcome: Outcome
  /** Regular types in the baseline. */
  readonly had: ReadonlyArray<string>
  /** Regular types from 1 February of the year. */
  readonly has: ReadonlyArray<string>
  /** Baseline types without days in the year. */
  readonly lost: ReadonlyArray<string>
}

export const profile = (days: ReadonlyArray<Days>, year: number): Profile => {
  const regular = Arr.filter(days, (d) => !d.unverified && !Arr.contains(NOT_REGULAR, d.key))
  const typesWhere = (keep: (date: string) => boolean) =>
    Arr.dedupe(Arr.map(Arr.filter(regular, (d) => Arr.some(d.dates, keep)), (d) => d.key))
  const had = typesWhere((d) => d >= `${year - 1}-10-01` && d <= `${year - 1}-12-31`)
  const has = typesWhere((d) => d >= `${year}-02-01` && d <= `${year}-12-31`)
  const lost = Arr.filter(had, (k) => !Arr.contains(has, k))
  const any = Arr.some(regular, (d) => d.dates.length > 0)
  const outcome: Outcome = had.length > 0
    ? (has.length === 0 ? "none" : lost.length > 0 ? "loseOne" : "complete")
    : has.length > 0
    ? "new"
    : any
    ? "outside"
    : Arr.some(days, (d) => d.key === "TREE" && d.dates.length > 0)
    ? "treeOnly"
    : "noSchedule"
  return { outcome, had, has, lost }
}

/** A home that was not judged: not found (code 164 counted as such, unconfirmed), no matching unit, an empty draw. */
export type Miss = "notFound" | "notFound164" | "unitMissing" | "drawEmpty"

export type Home = Profile | { readonly miss: Miss }

const bump = (counts: Readonly<Record<string, number>>, keys: ReadonlyArray<string>): Record<string, number> =>
  Arr.reduce(keys, { ...counts }, (acc, k) => ({ ...acc, [k]: (acc[k] ?? 0) + 1 }))

export interface Tally {
  readonly tried: number
  readonly outcomes: Readonly<Record<string, number>>
  /** For `none` homes: the baseline types they had. */
  readonly noneHad: Readonly<Record<string, number>>
  /** For `loseOne` homes: the types they lost. */
  readonly lostTypes: Readonly<Record<string, number>>
  /** Types with days in the year, over every judged home. */
  readonly hasTypes: Readonly<Record<string, number>>
}

export const tally = (homes: ReadonlyArray<Home>): Tally =>
  Arr.reduce(homes, { tried: 0, outcomes: {}, noneHad: {}, lostTypes: {}, hasTypes: {} } as Tally, (t, h) => ({
    tried: t.tried + 1,
    outcomes: bump(t.outcomes, ["miss" in h ? h.miss : h.outcome]),
    noneHad: "miss" in h || h.outcome !== "none" ? t.noneHad : bump(t.noneHad, h.had),
    lostTypes: "miss" in h || h.outcome !== "loseOne" ? t.lostTypes : bump(t.lostTypes, h.lost),
    hasTypes: "miss" in h ? t.hasTypes : bump(t.hasTypes, h.has)
  }))

/** Homes with a baseline a survey needs before it can say `complete`: the 30 homes of an admission sample. */
export const MIN_BASELINE = 30

/**
 * Strict on purpose: only `complete` could support an admission, and it needs evidence for every home.
 * - `gaps`: some home has no days in the year, lost a type, has days only outside both windows, or has only a
 *   Christmas-tree round.
 * - `noBaseline`: no home had a baseline day. The collector returned no days for the year before (it dropped them
 *   after New Year, or started this year), so the comparison is impossible: never admit on it.
 * - `cannotJudge`: a home is `new` or `noSchedule` (a home whose 2026 rounds the collector dropped looks the same as
 *   one that never had bins, and the survey has no evidence for either), or fewer than {@link MIN_BASELINE} homes had a
 *   baseline. Bring it to the owner; no tolerance is applied here.
 * - `complete`: at least {@link MIN_BASELINE} homes had a baseline, every one kept every type, and no home was `new`
 *   or `noSchedule`.
 */
export type Verdict = "gaps" | "noBaseline" | "cannotJudge" | "complete"

/** A run that stopped or timed out is reported as `incomplete`, whatever its counts show. */
export const runVerdict = (t: Tally, stopped: Option.Option<string>): Verdict | "incomplete" =>
  Option.isSome(stopped) ? "incomplete" : verdict(t)

export const verdict = (t: Tally): Verdict => {
  const n = (o: Outcome) => t.outcomes[o] ?? 0
  const baseline = n("complete") + n("loseOne") + n("none")
  return n("loseOne") + n("none") + n("treeOnly") + n("outside") > 0
    ? "gaps"
    : baseline === 0
    ? "noBaseline"
    : n("new") + n("noSchedule") > 0 || baseline < MIN_BASELINE
    ? "cannotJudge"
    : "complete"
}

/** Consecutive code-164 answers after which the survey stops: with no confirmation, a 164 outage would read as many unknown addresses. */
export const MAX_REFUSALS_IN_A_ROW = 8

/** What the address lookup answered, reduced to a tag: never the address. */
export type Lookup = "found" | "notFound" | "refused164" | `failed:${string}`

/** After a lookup: go on to the calendar, count a miss, or stop the survey. */
export type Step = { readonly go: true } | { readonly miss: Miss } | { readonly stop: string }

/**
 * The next step and the count of code-164 answers in a row. A 164 is counted as "not found" without the SDK's
 * three refusals; {@link MAX_REFUSALS_IN_A_ROW} in a row stop the survey. Any other failure stops it at once.
 */
export const afterLookup = (inRow: number, lookup: Lookup): { readonly inRow: number; readonly step: Step } =>
  lookup === "found"
    ? { inRow: 0, step: { go: true } }
    : lookup === "notFound"
    ? { inRow: 0, step: { miss: "notFound" } }
    : lookup === "refused164"
    ? inRow + 1 >= MAX_REFUSALS_IN_A_ROW
      ? { inRow: inRow + 1, step: { stop: `${inRow + 1} code-164 answers in a row` } }
      : { inRow: inRow + 1, step: { miss: "notFound164" } }
    : { inRow, step: { stop: `fetchAddress: ${lookup.slice("failed:".length)}` } }

/** Why a survey stopped early: a tag or a fixed text, never an address. */
export class Stopped extends Schema.TaggedError<Stopped>()("Stopped", { reason: Schema.String }) {}

/** A survey's homes so far, and why it stopped early, if it did: a stopped or timed-out survey is `incomplete`. */
export interface Run<H> {
  readonly homes: ReadonlyArray<H>
  readonly stopped: Option.Option<string>
}

/** Whether a home has a baseline: types in October to December of the year before. */
export const hasBaseline = (home: Home): boolean =>
  !("miss" in home) && (home.outcome === "complete" || home.outcome === "loseOne" || home.outcome === "none")

/** The most draws a survey makes for {@link MIN_BASELINE} homes with a baseline (25 of 30 drawn homes had one in Renswoude, 43 of 60 in Wageningen). */
export const MAX_DRAWS = 90

/**
 * Asks `one` for homes, one after another, until `wanted` of them have a baseline or `maxDraws` were drawn, keeping
 * each as it comes, so a survey that stops (`Stopped`) or runs past `budget` still returns the homes it has, with the
 * reason. The only rule for stopping early is the count of homes with a baseline, whatever they show, so it never
 * favours a clean result; a home that is `new` or without a schedule still keeps the verdict from `complete`.
 */
export const collect = <H, R>(options: {
  readonly wanted: number
  readonly maxDraws: number
  readonly one: Effect.Effect<H, Stopped, R>
  /** The home a draw gave, to count those with a baseline. */
  readonly home: (drawn: H) => Home
  readonly budget: Duration.Input
}): Effect.Effect<Run<H>, never, R> =>
  Effect.gen(function*() {
    const { wanted, maxDraws, one, budget } = options
    const done = yield* Ref.make<ReadonlyArray<H>>([])
    const loop: Effect.Effect<void, Stopped, R> = Effect.flatMap(Ref.get(done), (all) =>
      all.length >= maxDraws || Arr.filter(all, (h) => hasBaseline(options.home(h))).length >= wanted
        ? Effect.void
        : Effect.flatMap(one, (h) => Effect.andThen(Ref.update(done, (list) => [...list, h]), loop)))
    const stopped = yield* loop.pipe(
      Effect.timeoutOption(budget),
      Effect.map(Option.match({ onNone: () => Option.some("timed out"), onSome: () => Option.none<string>() })),
      Effect.catchTag("Stopped", (s) => Effect.succeed(Option.some(s.reason)))
    )
    return { homes: yield* Ref.get(done), stopped }
  })
