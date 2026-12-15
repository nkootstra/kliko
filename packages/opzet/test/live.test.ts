/**
 * Contract test against the real APIs: the proof behind the registry, and the
 * canary for upstream drift. Skipped unless `KLIKO_LIVE=1`.
 *
 * For every served municipality it picks random addresses from PDOK at run
 * time and asks the full stack (PDOK locator, every Opzet deployment) about
 * them. Addresses are never written down or logged: only counts are.
 *
 *   KLIKO_LIVE=1 bun run test
 *   KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=8 bun run test     # more addresses per municipality
 *   KLIKO_LIVE=1 KLIKO_LIVE_REPORT=/tmp/opzet.jsonl ... # counts per municipality, one JSON line each
 *   KLIKO_LIVE=1 KLIKO_LIVE_CANDIDATES=prezero:0226,0275 ... # survey candidate municipalities at a deployment
 *
 * Your own address is checked by the Ximmio live test only when it is in a
 * Ximmio municipality; this stack answers for Opzet municipalities alone.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Calendar, Collector, Municipality, PickupType, PlainDate, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import { Pdok } from "@kliko/pdok"
import { LiveSample, PublicationWatch } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Schema from "effect/Schema"
import { collectors, collectorsFor, Deployment, Opzet, OpzetPickupType } from "../src/index.ts"
import { aloneBeforeStart, deploymentsFor, handedOver, judgedThrough, judgeHome, windowOf } from "./liveStart.ts"
import { TOLERATES_ONE_IN_30 } from "./tolerance.ts"
import * as Watches from "./watches.ts"

const http = FetchHttpClient.layer
const sdk = Opzet.layer.pipe(Layer.provide(http))
const stackOver = (over: typeof collectors) =>
  Calendar.layer(over).pipe(
    Layer.provide(ResponseCache.layerNone),
    Layer.provide(Pdok.layer().pipe(Layer.provide(http))),
    Layer.provideMerge(sdk),
    Layer.provideMerge(http)
  )
const stack = stackOver(collectors)

/**
 * Candidates to survey, `deployment:code,code;deployment:code`: each is asked
 * at that deployment alone (so a municipality another collector serves can be
 * compared), and reported like a served one. Never a proof of "elsewhere".
 */
const candidates: ReadonlyArray<readonly [Deployment.Deployment, string]> = Arr.flatMap(
  (process.env["KLIKO_LIVE_CANDIDATES"] ?? "").split(";"),
  (group) => {
    const [id = "", codes = ""] = group.split(":")
    const deployment = Arr.findFirst(Deployment.deployments, (d) => d.id === id)
    return deployment._tag === "None"
      ? []
      : Arr.map(Arr.filter(codes.split(","), (c) => /^\d{4}$/.test(c)), (code) => [deployment.value, code] as const)
  }
)

/**
 * What happened to one address, as a tag. Errors are reduced to their tag
 * here, so an assertion failure can never print the address they carry.
 */
type Outcome =
  | "nextYear" // resolved at the deployment; regular pickups after January next year
  | "thisYearOnly" // resolved at the deployment; pickups, but none next calendar year
  | "noSchedule" // resolved at the deployment; no regular bin pickups (no kerbside collection)
  | "noScheduleLastYear" // watches only: no pickups left, but regular days in the year looked back on
  | "unknownAhead" // watches only: no regular pickup past the bar, but an unmapped stream dated past it
  | "elsewhere" // resolved at another deployment
  | "missedPlain" // not found, no letter or addition
  | "missedSuffix" // not found or ambiguous, with a letter or addition
  | `failed:${string}` // anything else, by error tag, twice in a row
  | `flaky:${string}` // failed once, then answered: reported, not failing

const NOT_REGULAR = Watches.NOT_REGULAR

const RawStream = Schema.Struct({
  id: Schema.Number,
  title: Schema.optionalKey(Schema.NullOr(Schema.String)),
  icon: Schema.optionalKey(Schema.NullOr(Schema.String))
})
const RawEntry = Schema.Struct({ afvalstroom_id: Schema.Number, ophaaldatum: Schema.String })

/**
 * The oracle: the days a deployment publishes for an address between two dates, read straight
 * from its API with nothing of the SDK's, less the streams the registry says are no collection and
 * any day after the deployment hands the municipality over. Kliko must show exactly these days.
 */
const publishedDays = (deployment: Deployment.Deployment, at: Calendar.Located, from: string, to: string) =>
  Effect.gen(function*() {
    const client = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk)
    const get = <S extends Schema.Top>(path: string, schema: S) =>
      client.get(`${deployment.host}/rest/adressen/${encodeURIComponent(at.address.id)}${path}`).pipe(
        Effect.flatMap(HttpClientResponse.schemaBodyJson(schema))
      )
    const streams = yield* get("/afvalstromen", Schema.Array(RawStream))
    const isSkipped = (stream: typeof RawStream.Type) =>
      deployment.icons[(stream.icon ?? "").trim().toLowerCase()] === "SKIP" ||
      Arr.some(deployment.titles, (t) => t.rule === "SKIP" && (stream.title ?? "").trim().toLowerCase().startsWith(t.startsWith.toLowerCase()))
    const skipped = Arr.map(Arr.filter(streams, isSkipped), (stream) => stream.id)
    const years = Arr.range(Number(from.slice(0, 4)), Number(to.slice(0, 4)))
    const entries = Arr.flatten(yield* Effect.forEach(years, (year) => get(`/kalender/${year}`, Schema.Array(RawEntry))))
    const handover = Arr.findFirst(deployment.handovers, (h) => h.municipality.code === at.municipality.code)
    const end = Option.match(handover, { onNone: () => to, onSome: (h) => h.lastDay < to ? h.lastDay : to })
    const days = Arr.map(Arr.filter(entries, (e) => !Arr.contains(skipped, e.afvalstroom_id)), (e) => e.ophaaldatum.slice(0, 10))
    return Arr.dedupe(Arr.sort(Arr.filter(days, (day) => day >= from && day <= end), Order.String))
  })

/** The oracle's look back, for a watch: whether the deployment's raw calendar for `year` has a regular day for the address. */
const hadRegularDays = (deployment: Deployment.Deployment, at: Calendar.Located, year: number) =>
  Effect.gen(function*() {
    const client = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk)
    const get = <S extends Schema.Top>(path: string, schema: S) =>
      client.get(`${deployment.host}/rest/adressen/${encodeURIComponent(at.address.id)}${path}`).pipe(
        Effect.flatMap(HttpClientResponse.schemaBodyJson(schema))
      )
    return Watches.hasRegularDay(deployment, yield* get("/afvalstromen", Schema.Array(RawStream)), yield* get(`/kalender/${year}`, Schema.Array(RawEntry)))
  })

/**
 * Dated streams seen live and left unmapped on purpose: their own text doesn't say whether they are
 * put out or brought in. Kliko shows them as "check with your collector", never as a bin. Anything new
 * fails the check until a rule in `Deployment.ts` covers it, decided from the stream's own text.
 */
const KNOWN_UNMAPPED: ReadonlyArray<string> = [
  "peelenmaas:Oud ijzer", // clubs may collect it; the text doesn't say at the door
  "alphenaandenrijn:Restafval" // the underground-container icon, but its text also covers a bin put out
]

const classify = (
  deployment: Deployment.Deployment,
  window: Collector.Window,
  sampled: LiveSample.Sampled,
  last: Array<string>,
  unknown: Array<string>,
  thisYear: Array<number>,
  fidelity: Array<string>,
  /** For a publication watch: the year to look back on for a home with no pickups left (see `Watches.watchOutcome`). */
  lookBack: Option.Option<number> = Option.none()
) =>
  Effect.gen(function*() {
    const calendar = yield* Calendar.Calendar
    const today = yield* PlainDate.today()
    const at = yield* calendar.resolve(sampled.input)
    if (at.collector.id !== deployment.id) return "elsewhere" satisfies Outcome
    // From the deployment's first day there when that is still ahead (Kliko never shows a day before it), through
    // its last day: across a switch the Calendar shows the next collector's days after it.
    const from = CoreTesting.firstAsked(window, today)
    const to = Option.match(window.lastDay, {
      onNone: () => PlainDate.addDays(today, 400),
      onSome: (last) => (last < PlainDate.addDays(today, 400) ? last : PlainDate.addDays(today, 400))
    })
    const pickups = yield* calendar.pickups(at, { from, to })
    // Every day the deployment publishes, and no other: compared with its raw API.
    const shown = Arr.dedupe(Arr.sort(Arr.flatMap(pickups, (p) => [p.date]), Order.String))
    fidelity.push(CoreTesting.compareDays(yield* publishedDays(deployment, at, from, to), shown))
    // Dated streams no icon maps: each counts as a bin to put out, so each must be looked at.
    unknown.push(...Arr.map(Arr.filter(pickups, (p) => PickupType.PickupType.guards.Unknown(p.type)), (p) => `${deployment.id}:${PickupType.key(p.type)}`))
    // Only regular bins count: an address whose only entries are a Christmas tree or branch round,
    // a textile run or a mobile drop-off truck has no kerbside collection of its own.
    // An unmapped stream is never proof of a collection either.
    const regularOf = (days: typeof pickups) =>
      Arr.filter(days, (p) => !Arr.contains(NOT_REGULAR, PickupType.key(p.type)) && !PickupType.isUnverified(p.type))
    const regular = regularOf(pickups)
    // In a handover's last fortnight the judgement reads on across the switch (see `judgedThrough`).
    const through = judgedThrough(window, today)
    const across = through > to ? Option.some(regularOf(yield* calendar.pickups(at, { from, to: through }))) : Option.none()
    // The last regular pickup listed here: how far the calendar reaches (a date, never an address).
    if (regular.length > 0) last.push(Arr.reduce(regular, "", (max, p) => p.date > max ? p.date : max))
    // Homes with a regular pickup still this year: a collector that takes over only next year has none.
    if (Arr.some(regular, (p) => p.date.slice(0, 4) === today.slice(0, 4))) thisYear.push(1)
    // Opzet's year calendars run about a week into the next year, so a pickup in early January
    // proves nothing: next year counts as published only with a pickup after January.
    // In December, next year must be published: a pickup after January. The rest of the year the
    // calendar must still run ahead (a pickup more than two weeks out), so January isn't "this year only".
    // A dated switch moves the bar to this collector's own window in the municipality (see `reach`).
    const reach = CoreTesting.reach(today, window)
    const base = judgeHome(regular, across, reach)
    if (Option.isNone(lookBack)) return base satisfies Outcome
    // A watch: next year under a new, unmapped icon counts as published; a run-out calendar is judged by last year's.
    const unknownAhead = Arr.some(pickups, (p) => PickupType.PickupType.guards.Unknown(p.type) && p.date > reach)
    const hadLastYear = base === "noSchedule" && !unknownAhead ? yield* hadRegularDays(deployment, at, lookBack.value) : false
    return Watches.watchOutcome(base, { unknownAhead, hadLastYear }) satisfies Outcome
  }).pipe(
    Effect.catch((error): Effect.Effect<Outcome> => {
      const missed: Outcome = sampled.hasSuffix || error._tag === "AmbiguousAddress" ? "missedSuffix" : "missedPlain"
      const failed: Outcome = `failed:${error._tag}`
      return Effect.succeed(error._tag === "AddressNotFound" || error._tag === "AmbiguousAddress" ? missed : failed)
    })
  )

const count = (outcomes: ReadonlyArray<Outcome>, outcome: Outcome) => Arr.filter(outcomes, (o) => o === outcome).length

/** Asks about `samples` random addresses in a municipality; returns counts only. */
const sample = (
  deployment: Deployment.Deployment,
  municipality: Municipality.Municipality,
  samples: number,
  lookBack: Option.Option<number> = Option.none()
) =>
  Effect.gen(function*() {
    const code = municipality.code
    const window = windowOf(deployment, municipality)
    const sampled = yield* LiveSample.randomAddresses({ code }, samples)
    const last: Array<string> = []
    const unknown: Array<string> = []
    const thisYear: Array<number> = []
    const fidelity: Array<string> = []
    const outcomes = yield* Effect.forEach(
      sampled,
      (s) => CoreTesting.retryFailedOnce(classify(deployment, window, s, last, unknown, thisYear, fidelity, lookBack))
    )
    return {
      tried: outcomes.length,
      nextYear: count(outcomes, "nextYear"),
      thisYearOnly: count(outcomes, "thisYearOnly"),
      noSchedule: count(outcomes, "noSchedule"),
      noScheduleLastYear: count(outcomes, "noScheduleLastYear"),
      unknownAhead: count(outcomes, "unknownAhead"),
      elsewhere: count(outcomes, "elsewhere"),
      missedPlain: count(outcomes, "missedPlain"),
      missedSuffix: count(outcomes, "missedSuffix"),
      failed: Arr.filter(outcomes, (o) => o.startsWith("failed:")),
      flaky: Arr.filter(outcomes, (o) => o.startsWith("flaky:")),
      unknownTypes: Arr.dedupe(unknown),
      withPickupsThisYear: thisYear.length,
      sameDaysAsPublished: Arr.filter(fidelity, (f) => f === "same").length,
      differentDays: Arr.filter(fidelity, (f) => f !== "same"),
      // The range of "last listed pickup" across homes: shows a calendar that stops early.
      lastPickup: Arr.isArrayNonEmpty(last) ? [Arr.reduce(last, "9999", (a, b) => b < a ? b : a), Arr.reduce(last, "", (a, b) => b > a ? b : a)] : []
    }
  })

type Tally = Effect.Success<ReturnType<typeof sample>>


/** The first sample's time limit, as before the recheck; a recheck gets its own. */
const FIRST_LIMIT = 180_000
const RECHECK_LIMIT = LiveSample.recheckLimit(5_000)

/** Every rule but next year's calendar: these fail at once, on the first sample and on a recheck. */
const strict = (tally: Tally) => {
  assert.deepStrictEqual(tally.failed, [], "no lookup failed")
  assert.deepStrictEqual(tally.differentDays, [], "Kliko shows exactly the days the deployment publishes")
  assert.deepStrictEqual(Arr.difference(tally.unknownTypes, KNOWN_UNMAPPED), [], "every dated stream is mapped or known")
  assert.isAbove(tally.nextYear, 0, "random addresses here resolve at this deployment with next year's pickups")
}

/** The earliest and latest of the rounds' `lastPickup` ranges, as one range again. */
const spanOf = (days: ReadonlyArray<string>): Array<string> =>
  days.length > 0 ? [Arr.reduce(days, "9999", (a, b) => b < a ? b : a), Arr.reduce(days, "", (a, b) => b > a ? b : a)] : []

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: every served municipality", () => {
  const cases = Arr.flatMap(Deployment.deployments, (deployment) => Arr.map(deployment.served, (m) => [deployment, m] as const))

  it.live.each(cases)("%s: %s", ([deployment, municipality]) =>
    Effect.gen(function*() {
      const samples = yield* LiveSample.samplesWanted
      // A deployment that starts here later, after another deployment, is asked alone until its first day.
      const today = yield* PlainDate.today()
      // Past its last day here the municipality is routed elsewhere: due, not sampled.
      const window = windowOf(deployment, municipality)
      const over = handedOver(window, today)
      // A dated handover is a reminder in the summary: not yet until its last day has passed, then due.
      if (Option.isSome(window.lastDay)) {
        PublicationWatch.remind({
          watch: `${deployment.id} hands ${municipality.name} over after ${window.lastDay.value}`,
          code: municipality.code,
          due: Option.isSome(over)
        })
      }
      if (Option.isSome(over)) {
        return assert.fail(
          `due: ${deployment.id} handed ${municipality.name} over after ${over.value}. Drop it from served and its handover ` +
            "in Deployment.ts and run bun run coverage (see .github/live-check.md)"
        )
      }
      const preview = aloneBeforeStart(Deployment.deployments, deployment, municipality, today)
      // The first sample and any recheck ask through the same stack, so dated switches are honoured in both.
      const ask = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(Effect.provide(stackOver(collectorsFor(deploymentsFor(Deployment.deployments, deployment, municipality, today)))))
      const tally = yield* ask(sample(deployment, municipality, samples)).pipe(Effect.timeout(FIRST_LIMIT))
      // Counts only: one JSON line per municipality (and one per recheck), for VERIFICATION.md and the nightly summary.
      LiveSample.report({ deployment: deployment.id, code: municipality.code, preview, ...tally })
      strict(tally)
      if (!Arr.contains(TOLERATES_ONE_IN_30, deployment.id)) {
        return assert.strictEqual(tally.thisYearOnly, 0, "every address with a schedule has next year's pickups")
      }
      const first = LiveSample.nextYearVerdict({ asked: samples, ...tally }, "first")
      if (first !== "recheck") return assert.strictEqual(first, "pass", LiveSample.verdictMessage(first))
      const rounds = yield* ask(LiveSample.recheckSample((n) => sample(deployment, municipality, n))).pipe(Effect.timeout(RECHECK_LIMIT))
      // Combining rounds joins their `lastPickup` ranges; it is one range again here.
      const recheck = { ...rounds, lastPickup: spanOf(rounds.lastPickup) }
      LiveSample.report({ deployment: deployment.id, code: municipality.code, preview, recheck: true, ...recheck })
      strict(recheck)
      const verdict = LiveSample.nextYearVerdict({ asked: LiveSample.RECHECK_DRAWS, ...recheck }, "recheck")
      assert.strictEqual(verdict, "pass", LiveSample.verdictMessage(verdict))
    }).pipe(Effect.provide(sdk)), FIRST_LIMIT + RECHECK_LIMIT + 10_000)
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: dated starts", () => {
  // Once a first day has passed, the switch has happened: the entry (and its "from <day>" in the README) should go.
  it.live("dated starts: due once the first day has passed", () =>
    Effect.gen(function*() {
      const due = CoreTesting.startsDue(yield* collectors, yield* PlainDate.today())
      PublicationWatch.remind({ watch: "Opzet dated starts past their first day", code: "", due: due.length > 0 })
      assert.deepStrictEqual(due, [], `due: drop these starts entries and run bun run coverage: ${Arr.join(due, ", ")}`)
    }).pipe(Effect.provide(sdk)))
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: streams listed as not dated yet", () => {
  // Each `undated` icon, per served municipality: answered as "not published" while undated, "due" once dated.
  const cases = Arr.flatMap(Deployment.deployments, (deployment) =>
    Arr.flatMap(deployment.undated, (icon) => Arr.map(deployment.served, (m) => [deployment, m, icon] as const)))

  it.live.each(cases)("%s: %s, %s not dated yet", ([deployment, municipality, icon]) =>
    Effect.gen(function*() {
      const calendar = yield* Calendar.Calendar
      const client = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk)
      const today = yield* PlainDate.today()
      const years = [Number(today.slice(0, 4)), Number(today.slice(0, 4)) + 1]
      const sampled = yield* LiveSample.randomAddresses({ code: municipality.code }, yield* LiveSample.samplesWanted)
      // Per home: "dated" (the deployment now dates it), "noted" (listed, answered as not published), "missing"
      // (listed, undated, yet no note), "absent" (no such stream), "notAnswered" (not found here, or a failed lookup). Counts only.
      const outcomes = yield* Effect.forEach(sampled, (s) =>
        Effect.gen(function*() {
          const at = yield* calendar.resolve(s.input)
          const get = <S extends Schema.Top>(path: string, schema: S) =>
            client.get(`${deployment.host}/rest/adressen/${encodeURIComponent(at.address.id)}${path}`).pipe(
              Effect.flatMap(HttpClientResponse.schemaBodyJson(schema))
            )
          const streams = Arr.filter(yield* get("/afvalstromen", Schema.Array(RawStream)), (st) =>
            (st.icon ?? "").trim().toLowerCase() === icon)
          if (streams.length === 0) return "absent"
          const entries = Arr.flatten(yield* Effect.forEach(years, (year) => get(`/kalender/${year}`, Schema.Array(RawEntry))))
          if (Arr.some(entries, (e) => Arr.some(streams, (st) => st.id === e.afvalstroom_id))) return "dated"
          // The note must be for this stream's own type (paper for Best's paper), not any not-published type.
          const types = Arr.map(
            Arr.getSomes(Arr.map(streams, (st) =>
              OpzetPickupType.fromStream({ id: st.id, title: st.title ?? "", icon: st.icon ?? null }, deployment.icons, deployment.titles))),
            PickupType.key
          )
          const notes = yield* calendar.unresolved(at)
          return Arr.some(notes, (n) => n.reason === "not_published" && Arr.contains(types, PickupType.key(n.type))) ? "noted" : "missing"
        }).pipe(Effect.catch(() => Effect.succeed("notAnswered"))))
      const n = (outcome: string) => Arr.filter(outcomes, (o) => o === outcome).length
      const tally = {
        tried: outcomes.length,
        dated: n("dated"),
        noted: n("noted"),
        missing: n("missing"),
        absent: n("absent"),
        notAnswered: n("notAnswered")
      }
      LiveSample.report({ deployment: deployment.id, code: municipality.code, undated: icon, ...tally })
      // A home that lists the stream undated but gets no note is a bug, not "not yet": a failure, by name.
      const counts: PublicationWatch.Counts = {
        asked: tally.tried,
        published: tally.dated,
        notYet: tally.noted,
        unjudged: tally.absent + tally.notAnswered,
        failed: Arr.filter(outcomes, (o) => o === "missing")
      }
      PublicationWatch.report({ watch: `${deployment.id} ${icon} dated`, code: municipality.code, counts, verdict: PublicationWatch.verdict(counts) })
      assert.strictEqual(tally.dated, 0, `due: ${deployment.id} now dates ${icon}; drop it from \`undated\` in Deployment.ts`)
      assert.strictEqual(tally.missing, 0, `every home with ${icon} is told its days are not published yet`)
      assert.isAbove(tally.noted, 0, `some home lists ${icon}`)
    }).pipe(Effect.provide(stackOver(collectorsFor([deployment])))), 180_000)
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1" || candidates.length === 0)("live: candidate municipalities", () => {
  it.live.each(candidates)("%s: candidate %s", ([deployment, code]) => {
    // Only the candidate: the deployment's own handovers and starts name municipalities this survey does not serve.
    const candidate: Deployment.Deployment = { ...deployment, served: [Municipality.make(code, code)], excluded: [], handovers: [], starts: [] }
    return Effect.gen(function*() {
      const samples = yield* LiveSample.samplesWanted
      const tally = yield* sample(candidate, Municipality.make(code, code), samples)
      LiveSample.report({ deployment: deployment.id, code, candidate: true, ...tally })
    }).pipe(Effect.provide(stackOver(collectorsFor([candidate]))))
  }, 180_000)
})

/** The year GAD has not published in its API (0 of 175 sampled homes with a calendar on 14 December 2026). */
const GAD_MISSING_YEAR = 2027
/** Homes asked per GAD municipality each night: enough to see a published year, small enough for GAD's host. */
const GAD_WATCH_HOMES = 6

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: GAD's next calendar", () => {
  const gad = Arr.findFirst(Deployment.deployments, (d) => d.id === "gad")
  const cases = Option.match(gad, { onNone: () => [], onSome: (d) => Arr.map(d.excluded, (e) => [d, e.municipality] as const) })

  it("GAD is still registered with its excluded municipalities", () => assert.isAbove(cases.length, 0))

  // Asked at GAD alone, like a candidate: a regular pickup after January of the missing year means GAD has published it.
  it.live.each(cases)("%s: %s not due until GAD lists its next calendar", ([deployment, municipality]) => {
    const candidate: Deployment.Deployment = { ...deployment, served: [municipality], excluded: [], handovers: [], starts: [] }
    return Effect.gen(function*() {
      // A home with no pickups left is judged by GAD's calendar for the year before the missing one.
      const tally = yield* sample(candidate, municipality, GAD_WATCH_HOMES, Option.some(GAD_MISSING_YEAR - 1))
      LiveSample.report({ deployment: deployment.id, code: municipality.code, stratum: `${GAD_MISSING_YEAR} watch`, ...tally })
      // See Watches.gadCounts: a home with no pickups left is judged only when GAD had regular days for it last year.
      const counts = Watches.gadCounts(tally)
      const verdict = PublicationWatch.verdict(counts)
      PublicationWatch.report({ watch: `GAD ${GAD_MISSING_YEAR}`, code: municipality.code, counts, verdict })
      assert.strictEqual(
        verdict,
        "notYet",
        PublicationWatch.message(verdict, counts, `GAD now lists ${GAD_MISSING_YEAR} for ${municipality.name}. Prove it and serve it (see .github/live-check.md)`)
      )
    }).pipe(Effect.provide(stackOver(collectorsFor([candidate]))))
  }, 120_000)
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: excluded municipalities", () => {
  const servedCodes = Arr.flatMap(Deployment.deployments, (d) => Arr.map(d.served, (m) => m.code))
  const cases = Arr.flatMap(Deployment.deployments, (deployment) => Arr.map(deployment.excluded, (e) => [deployment, e.municipality] as const))

  it.live.each(cases)("%s: %s never reaches the deployment that leaves it out", ([deployment, municipality]) =>
    Effect.gen(function*() {
      const calendar = yield* Calendar.Calendar
      // PDOK sometimes returns no address for a random offset: draw again rather than fail.
      const sampled = yield* LiveSample.someAddress({ code: municipality.code })
      // Reduced to a tag or collector id first: a surprise success would otherwise print the address.
      const outcome = yield* calendar.resolve(sampled.input).pipe(
        Effect.map((at) => `resolved:${at.collector.id}`),
        Effect.catch((error) => Effect.succeed(error._tag))
      )
      assert.notStrictEqual(outcome, `resolved:${deployment.id}`)
      // Served by nobody: told why. Served by another deployment: routed there (or not found/ambiguous there).
      if (!Arr.contains(servedCodes, municipality.code)) assert.strictEqual(outcome, "NotCovered")
      else assert.notStrictEqual(outcome, "NotCovered")
    }).pipe(Effect.provide(stack)), 60_000)
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: every deployment's own answers", () => {
  it.live.each(Deployment.deployments)("$id answers an unknown address with []", (deployment) =>
    Effect.gen(function*() {
      const api = (yield* Opzet).forDeployment(deployment)
      // 0000ZZ cannot exist: Dutch postcodes start at 1000.
      const query = yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" }))
      const error = yield* Effect.flip(api.findAddresses(query))
      assert.strictEqual(error._tag, "AddressNotFound")
    }).pipe(Effect.provide(sdk)), 30_000)
})
