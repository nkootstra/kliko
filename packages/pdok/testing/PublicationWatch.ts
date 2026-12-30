/**
 * For the provider live tests only: a publication watch. It asks a few random
 * homes in a municipality Kliko leaves out (or a stream it leaves undated)
 * whether the collector has now published what was missing, and fails the
 * nightly check with "due" once one has, so a person proves it and serves it.
 *
 * It never admits anything: "due" is a failing test and a counts-only report
 * line, nothing more. Admission stays the package's own live test at 30 homes.
 *
 * It never passes on nothing: a watch is "not yet" only when at least
 * `minJudged` homes had a calendar to judge and no lookup failed. Otherwise it
 * is "could not judge", which fails too, so an empty answer, a dropped
 * municipality or a broken oracle is looked at rather than read as "not yet".
 *
 * Privacy: a probe sees the sampled address; the watch keeps only its
 * judgement, and a failure only as its error's tag.
 */
import * as Arr from "effect/Array"
import * as Clock from "effect/Clock"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import type * as HttpClient from "effect/http/HttpClient"
import * as Pdok from "../src/Pdok.ts"
import * as LiveSample from "./LiveSample.ts"

/**
 * One home, as a probe judges it:
 * - `published`: the collector now lists what was missing (the year, the stream, the address).
 * - `notYet`: the home has a calendar, and it still lacks what was missing.
 * - `unjudged`: the collector answered, but the home has nothing to judge (no calendar, not on the platform).
 */
export type Judgement = "published" | "notYet" | "unjudged"

/** What a watch found: counts, and the tags of the lookups that failed. */
export interface Counts {
  readonly asked: number
  readonly published: number
  readonly notYet: number
  readonly unjudged: number
  readonly failed: ReadonlyArray<string>
}

/**
 * - `due`: some home shows it published (or a reminder's day has come): act on it.
 * - `notYet`: at least `minJudged` homes were judged, none shows it, no lookup failed.
 * - `unjudged`: too few homes to judge, or a lookup failed: look at the watch itself.
 */
export type Verdict = "due" | "notYet" | "unjudged"

/** The verdict, from counts alone. "due" wins: a published home is news even if another lookup failed. */
export const verdict = (counts: Counts, minJudged = 1): Verdict =>
  counts.published > 0 ? "due" : counts.failed.length === 0 && counts.notYet >= Math.max(1, minJudged) ? "notYet" : "unjudged"

/** Counts from judgements and failure tags. */
export const tally = (judgements: ReadonlyArray<Judgement>, failed: ReadonlyArray<string> = []): Counts => ({
  asked: judgements.length + failed.length,
  published: Arr.filter(judgements, (j) => j === "published").length,
  notYet: Arr.filter(judgements, (j) => j === "notYet").length,
  unjudged: Arr.filter(judgements, (j) => j === "unjudged").length,
  failed
})

/**
 * Counts judged only beside a control: when the control (homes the collector
 * must know, asked in the same run) is not "not yet", no home of the watch is
 * judged either, so the watch is "due" or "could not judge", never "not yet".
 */
export const controlled = (counts: Counts, control: Counts): Counts =>
  verdict(control) === "notYet" ? counts : { ...counts, notYet: 0, unjudged: counts.unjudged + counts.notYet }

/**
 * Counts for a watch that is due only when every judged home is published: a municipality left out because its
 * collector had published for some homes only. There a published home proves nothing while another still waits,
 * and a failed lookup could be the home that waits, so either leaves the published homes unjudged.
 */
export const everyHome = (counts: Counts): Counts =>
  counts.notYet === 0 && counts.failed.length === 0 ? counts : { ...counts, published: 0, unjudged: counts.unjudged + counts.published }

/**
 * A watch that is due only when every judged home is published (`everyHome`) and samples a few homes a night. Where
 * few homes wait, a small sample without one is luck as often as not, so a first sample read as "due" is judged again
 * on one recheck of fresh homes (`LiveSample.recheckSample`: up to `RECHECK_ROUNDS` draws until `RECHECK_HOMES` homes
 * are judged, published or not yet as `homeCounts` counts them, so a home waiting after the year turns counts too), on
 * those alone. A recheck that judged fewer than `RECHECK_HOMES` homes leaves its published homes unjudged, never
 * "due": a home it saw waiting still makes it "not yet", and with none it could not judge (as
 * `LiveSample.nextYearVerdict`'s `tooFew`). Any other first verdict stands. At most one recheck a run, and
 * a recheck is never rechecked. `homeCounts` is each home's judgement before `everyHome`; the counts returned are the
 * watch's.
 */
export const recheckIfDue = <T extends LiveSample.Tally<T>, E, R>(
  first: T,
  homeCounts: (tally: T) => Counts,
  draw: (samples: number) => Effect.Effect<T, E, R>
): Effect.Effect<{ readonly tally: T; readonly recheck: boolean; readonly counts: Counts }, E, R> => {
  const judged = (tally: T) => homeCounts(tally).published + homeCounts(tally).notYet
  const firstCounts = everyHome(homeCounts(first))
  return verdict(firstCounts) === "due"
    ? Effect.map(LiveSample.recheckSample(draw, judged), (tally) => {
      const c = homeCounts(tally)
      const counts = judged(tally) < LiveSample.RECHECK_HOMES
        ? { ...c, published: 0, unjudged: c.unjudged + c.published }
        : everyHome(c)
      return { tally, recheck: true, counts }
    })
    : Effect.succeed({ tally: first, recheck: false, counts: firstCounts })
}

/**
 * An error reduced to its tag: a request or response in it could print the address. PDOK refusing a draw keeps its
 * status (`SampleFailed HTTP 429`, `LiveSample.failureTag`), so the nightly summary shows the refusal.
 */
export const tagOf = (error: unknown): string => LiveSample.failureTag(error)

/** One home's judgement, or the failure's tag alone. */
type Probed = { readonly judged: Judgement } | { readonly failed: string }

/** How many draws a watch makes at most, per home it wants judged: a few homes without a calendar do not stop it. */
export const DRAWS_PER_HOME = 5

/**
 * The longest one `Upstream.send` can take with a per-attempt timeout `timeout`: under 3 × `timeout`. Its first
 * attempt fails by `timeout` at the latest; `Upstream.budgeted` starts a retry only while the retry's start is less
 * than `timeout` after that failure; and the last retry runs `timeout` at most. So a lookup that succeeds on its
 * retry always ends within it.
 */
export const sendBound = (timeout: Duration.Input): Duration.Duration => Duration.times(Duration.fromInputUnsafe(timeout), 3)

/**
 * What one request a probe sends raw (outside any SDK: no timeout, no retry of its own) is allowed: the 10 seconds
 * Kliko gives one attempt by default (every SDK's `DEFAULT_REQUEST_TIMEOUT`). A stated allowance, not a derived
 * bound: such a request has no budget of its own.
 */
export const RAW_REQUEST: Duration.Duration = Duration.seconds(10)

/** A probe's time limit for `count` raw requests, one after another ({@link RAW_REQUEST} each). */
export const rawRequests = (count: number): Duration.Duration => Duration.times(RAW_REQUEST, count)

/**
 * What one PDOK draw (`LiveSample.someAddress`) is allowed: up to 4 tries (it retries 3 times) of 2 requests,
 * each PDOK's own per-request timeout (`Pdok.defaults.requestTimeout`, 5 s). A stated allowance: the sampler's
 * requests carry no timeout of their own.
 */
export const PDOK_DRAW: Duration.Duration = Duration.times(Pdok.defaults.requestTimeout, 4 * 2)

/**
 * What a watch is asked to do, as {@link probe} takes it, without the probe itself. `probeTimeout` is what one
 * probe may take: its requests' bounds added up ({@link sendBound} for a lookup through an SDK, {@link rawRequests}
 * for raw ones), so a probe that succeeds within its requests' own budgets, retries included, never times out.
 */
export interface Plan {
  readonly homes: number
  readonly probeTimeout: Duration.Duration
  readonly pace?: Duration.Input
  readonly maxDraws?: number
}

const PACE: Duration.Input = "1 second"

/** The most draws a watch makes. */
export const maxDrawsOf = (plan: Plan): number => plan.maxDraws ?? DRAWS_PER_HOME * plan.homes

/** One draw at its limits: the PDOK draw, the probe, and the pace after it. */
export const drawLimit = (plan: Plan): Duration.Duration =>
  Duration.sum(Duration.sum(PDOK_DRAW, plan.probeTimeout), Duration.fromInputUnsafe(plan.pace ?? PACE))

/**
 * The longest a watch can take: the time its wanted homes would take with every draw at its limits. A watch starts
 * a draw only while that draw, at its limits, would end within this, so its first `homes` draws always run, and the
 * draws past them (for homes left unjudged) share what the first ones left unused, up to `maxDrawsOf` in all.
 */
export const worstCase = (plan: Plan): Duration.Duration => Duration.times(drawLimit(plan), plan.homes)

/**
 * A live test's time limit, in milliseconds, for the watches it runs one after another: their worst cases
 * together, and 10 seconds for the rest of the test (a report line, an assertion).
 */
export const testTimeout = (...plans: ReadonlyArray<Plan>): number =>
  Arr.reduce(plans, 10_000, (ms, plan) => ms + Duration.toMillis(worstCase(plan)))

/**
 * Draws random homes in `area`, one at a time with `pace` between them, and judges each with `probe`, until
 * `homes` homes are judged (published or not yet), at most `maxDraws` draws (`DRAWS_PER_HOME` per home: 20
 * for four), and only while the next draw, at its limits, would end within the watch's time (`worstCase`). A home
 * with nothing to judge (no calendar, a unit the collector does not know) draws another, so a watch "could not
 * judge" only after its draws or its time ran out. A failed probe counts as a failure, by its tag; a
 * failed draw too (as `SampleFailed`), and a PDOK draw past `PDOK_DRAW` or a probe past the plan's `probeTimeout`
 * (as `TimeoutError`), so a watch that drew
 * nothing fails. The first failure ends the watch: it
 * cannot be "not yet" any more, and an outage is not asked again and again.
 */
export const probe = <E, R>(options: Plan & {
  readonly area: LiveSample.Area
  readonly probe: (home: LiveSample.Sampled) => Effect.Effect<Judgement, E, R>
}): Effect.Effect<Counts, never, R | HttpClient.HttpClient> => {
  const maxDraws = maxDrawsOf(options)
  const limit = Duration.toMillis(drawLimit(options))
  const budget = Duration.toMillis(worstCase(options))
  const one = LiveSample.someAddress(options.area).pipe(
    Effect.timeout(PDOK_DRAW),
    Effect.flatMap((home) => Effect.timeout(options.probe(home), options.probeTimeout)),
    Effect.map((judged): Probed => ({ judged })),
    Effect.catch((error) => Effect.succeed<Probed>({ failed: tagOf(error) })),
    Effect.tap(() => Effect.sleep(options.pace ?? PACE))
  )
  const judged = (drawn: ReadonlyArray<Probed>) =>
    Arr.filter(drawn, (p) => "judged" in p && p.judged !== "unjudged").length
  const more = (start: number, drawn: ReadonlyArray<Probed>): Effect.Effect<ReadonlyArray<Probed>, never, R | HttpClient.HttpClient> =>
    judged(drawn) >= options.homes || drawn.length >= maxDraws || Arr.some(drawn, (p) => "failed" in p)
      ? Effect.succeed(drawn)
      : Effect.flatMap(Clock.currentTimeMillis, (now) =>
        now - start + limit > budget ? Effect.succeed(drawn) : Effect.flatMap(one, (p) => more(start, [...drawn, p])))
  return Effect.map(Effect.flatMap(Clock.currentTimeMillis, (start) => more(start, [])), (drawn) =>
    tally(
      Arr.flatMap(drawn, (p) => ("judged" in p ? [p.judged] : [])),
      Arr.flatMap(drawn, (p) => ("failed" in p ? [p.failed] : []))
    ))
}

/**
 * Counts only: one report line for the nightly summary's "Publication watches"
 * section. `watch` names what is watched ("GAD 2027", "Best paper"), never an address.
 */
export const report = (line: { readonly watch: string; readonly code: string; readonly counts: Counts; readonly verdict: Verdict }): void =>
  LiveSample.report({ watch: line.watch, code: line.code, verdict: line.verdict, ...line.counts })

/**
 * A reminder with no homes to ask (a dated move, a key's expiry): due or not,
 * from the registry or the clock alone. Reported like a watch; `code` may be
 * empty for a reminder over many municipalities.
 */
export const remind = (line: { readonly watch: string; readonly code: string; readonly due: boolean }): Verdict => {
  const v: Verdict = line.due ? "due" : "notYet"
  LiveSample.report({ watch: line.watch, code: line.code, verdict: v })
  return v
}

/**
 * A dated switch (a start or a handover) whose day has passed: reported as "switched", never due and never
 * failing. The entry stays in the registry for good, so a past day before the switch stays a gap.
 */
export const switched = (line: { readonly watch: string; readonly code: string }): void =>
  LiveSample.report({ watch: line.watch, code: line.code, verdict: "switched" })

/**
 * A reminder that cannot be judged (a key whose expiry cannot be read, a secret
 * missing where it must be set): reported as "could not judge", like a watch.
 */
export const cannotJudge = (line: { readonly watch: string; readonly code: string }): Verdict => {
  LiveSample.report({ watch: line.watch, code: line.code, verdict: "unjudged" })
  return "unjudged"
}

/** The failure message for a verdict that is not `notYet`; `due` is the package's own instruction. Names no address. */
export const message = (v: Verdict, counts: Counts, due: string, minJudged = 1): string =>
  v === "due"
    ? `due: ${due}`
    : v === "unjudged"
    ? `could not judge: ${counts.notYet} of ${counts.asked} homes had a calendar to judge (at least ${Math.max(1, minJudged)} needed)` +
      (counts.failed.length > 0 ? `, ${counts.failed.length} lookups failed (${Arr.join(Arr.dedupe(counts.failed), ", ")})` : "")
    : "not yet"
