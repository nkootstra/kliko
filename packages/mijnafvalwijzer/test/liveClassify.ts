/**
 * How the MijnAfvalwijzer live test samples a municipality and judges each home, with its oracles (the page read
 * again, and the site's own answer behind `NotListed`): moved out of `live.test.ts` so it runs offline too
 * (`hostLatch.test.ts`, over the in-memory site). Counts and tags only: never an address.
 */
import { Calendar, PickupType, PlainDate, Testing as CoreTesting } from "@kliko/core"
import { LiveOutcome, LiveRefusal, LiveSample } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as Order from "effect/Order"
import * as Uncarried from "./uncarried.ts"
import * as Tynaarlo from "./tynaarlo.ts"
import * as Redraw from "./redraw.ts"
import { notInTable, pageDays, pageEntries, type PathAnswer, siteVerdict, suffixForms, typesVerdict } from "./oracle.ts"
import { typedDays, unknownPairs } from "./unknownPairs.ts"
import { MijnAfvalwijzerConfig, type Registry } from "../src/index.ts"

/** The pause after each address of a partial entry (paced, sequential). */
export const PARTIAL_PACE = "4 seconds"

/**
 * The site's answer behind `NotListed` when it is neither a page nor "unknown": a 403 or 429 is the host's refusal,
 * in the words the latch reads; any other status is the oracle's (`failed:oracle status <n>`).
 */
const siteFailure = (answer: string): `failed:${string}` =>
  answer === "status 403" || answer === "status 429" ? `failed:refused: oracle: HTTP ${answer.slice(7)}` : `failed:oracle ${answer}`

/**
 * What happened to one address, as a tag. Errors are reduced to their tag
 * here, so an assertion failure can never print the address they carry.
 */
export type Outcome =
  | "nextYear" // resolved here; regular pickups after January next year
  | "thisYearOnly" // resolved here; pickups, but none next calendar year
  | "noSchedule" // resolved here; no regular bin pickups (no kerbside collection)
  | "elsewhere" // resolved at another collector
  | "missedPlain" // not found, no letter or addition
  | "missedSuffix" // not found or ambiguous, with a letter or addition
  | "notListed" // a real address the calendar does not list (Rotterdam), and the site's own answer agrees
  | "notListedButShown" // NotListed, yet the site shows a calendar for it: a bug
  | `failed:${string}` // anything else, by error tag, twice in a row

const NOT_REGULAR: ReadonlyArray<string> = ["TREE", "BRANCHES", "TEXTILE", "MOBILE_DROP_OFF"]

/** The site's answer for one path, without the SDK and without following a redirect. Fixed words only. */
const pathAnswer = (path: string) =>
  Effect.gen(function*() {
    // A refusal, a failure to connect or no answer within the oracle's limit is the host's (`LiveOutcome.oracle`).
    const response = yield* LiveOutcome.oracle(
      (yield* HttpClient.HttpClient).execute(HttpClientRequest.get(`${MijnAfvalwijzerConfig.HOST}${path}`)).pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" })
      )
    )
    const location = response.headers["location"] ?? ""
    const answer: PathAnswer = response.status >= 300 && response.status < 400 && /\/error\/?$/.test(location)
      ? "unknown"
      : response.status === 200
      ? "page"
      : `status ${response.status}`
    return answer
  })

/**
 * The oracle for `NotListed`: the site's own answer for the address, asked
 * here without the SDK, under every spelling of its letter and addition, one
 * at a time. `page` when any spelling has a calendar page. `unknown` only when
 * the site sends its own spelling (the first) to its "unknown address" page
 * and every other one there too or to a 404 (a path it does not route, which
 * is no calendar either); else the first other status. Fixed words only,
 * never the address or the response.
 */
const siteAnswer = (input: LiveSample.Sampled["input"]) =>
  Effect.gen(function*() {
    const postCode = input.postCode.replace(/\s/g, "").toUpperCase()
    const base = `/nl/${postCode}/${String(input.houseNumber).trim()}/`
    const answers = yield* Effect.forEach(
      suffixForms(input.houseLetter ?? "", input.addition ?? ""),
      (form) => pathAnswer(`${base}${encodeURIComponent(form)}`)
    )
    return siteVerdict(answers)
  })

const classify = (
  deployment: Registry.Entry,
  sampled: LiveSample.Sampled,
  seen: Array<string>,
  fidelity: Array<string>,
  typeFidelity: Array<string>,
  notTyped: Array<string>,
  shortTypes: Array<string>,
  stopped: Array<ReadonlyArray<string>>,
  uncarriedShown: Array<ReadonlyArray<string>>,
  paper: Array<Tynaarlo.PaperShape>
) =>
  Effect.gen(function*() {
    const calendar = yield* Calendar.Calendar
    const today = yield* PlainDate.today()
    const at = yield* calendar.resolve(sampled.input)
    if (at.collector.id !== deployment.id) return "elsewhere" satisfies Outcome
    const to = PlainDate.addDays(today, 400)
    const all = yield* calendar.pickups(at, { from: CoreTesting.lookBack(today), to })
    const pickups = Arr.filter(all, (p) => p.date >= today)
    // The page is read again here (test only): for the codes no rule covers, and as the oracle.
    const client = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk)
    const html = yield* LiveOutcome.oracle(Effect.flatMap(client.get(`${MijnAfvalwijzerConfig.HOST}${at.address.id}`), (r) => r.text))
    seen.push(...(yield* unknownPairs(deployment, html)))
    // Every day the page shows, and no other; and on each day the bins the page names (`oracle.ts`, its own reading
    // of the page and its labels). Entries the oracle cannot read keep their days, and are counted.
    const published = pageEntries(html, today, to)
    const shown = Arr.dedupe(Arr.sort(Arr.map(pickups, (p) => p.date), Order.String))
    fidelity.push(CoreTesting.compareDays(pageDays(published), shown))
    typeFidelity.push(typesVerdict(published, typedDays(pickups)))
    notTyped.push(...notInTable(published))
    // Only regular bins count: an address whose only entries are a Christmas tree or branch round,
    // a textile run or a mobile drop-off truck has no kerbside collection of its own.
    // An Unknown type is never proof of a collection: only mapped bins count.
    // The days just past count too: a home whose bins stopped then is "this year only", not a home without bins.
    const regular = Arr.filter(all, (p) =>
      !Arr.contains(NOT_REGULAR, PickupType.key(p.type)) && !PickupType.PickupType.guards.Unknown(p.type))
    // A page that shows only the first days of next year proves nothing: next year counts as
    // published only with a pickup after January.
    // In December, next year must be published: a pickup after January. The rest of the year the
    // calendar must still run ahead (a pickup more than two weeks out), so January isn't "this year only".
    // A dated switch moves the bar to this collector's own window in the municipality (see `reach`).
    const outcome = CoreTesting.calendarOf(regular, today, CoreTesting.windowAt(calendar.collectors, at))
    stopped.push(CoreTesting.stoppedTypes(regular, today, CoreTesting.windowAt(calendar.collectors, at)))
    // Types the entry declares its calendar does not carry (`uncarried`): none may show up. Counted here, after
    // every step that can fail, so a retried home counts once.
    uncarriedShown.push(Uncarried.shownTypes(deployment, all))
    // Each home's paper by year (measured for Tynaarlo, see `tynaarlo.ts`), counted once a home as above.
    paper.push(Tynaarlo.paperShape(all, today))
    if (outcome !== "thisYearOnly") return outcome satisfies Outcome
    // Which bins a short calendar has (type keys only): tells a real gap from a stray round.
    shortTypes.push(...Arr.map(regular, (p) => PickupType.key(p.type)))
    return outcome satisfies Outcome
  }).pipe(
    Effect.catch((error): Effect.Effect<Outcome, never, HttpClient.HttpClient> => {
      // Our own fixed wording, never page content: safe to count.
      if (error._tag === "CollectorUnavailable") return Effect.succeed(LiveOutcome.failed(error) satisfies Outcome)
      // The page read again for the oracle, in the words the latch and the nightly summary read (`LiveOutcome.oracle`).
      if (error._tag === "OracleFailure") return Effect.succeed(error.outcome satisfies Outcome)
      // A real address the calendar does not list: only if the site itself does not know it.
      if (error._tag === "NotListed") {
        return siteAnswer(sampled.input).pipe(
          Effect.map((answer): Outcome =>
            answer === "unknown" ? "notListed" : answer === "page" ? "notListedButShown" : siteFailure(answer)),
          Effect.catch((failure) => Effect.succeed<Outcome>(failure.outcome))
        )
      }
      const missed: Outcome = sampled.hasSuffix || error._tag === "AmbiguousAddress" ? "missedSuffix" : "missedPlain"
      const failed: Outcome = `failed:${error._tag}`
      return Effect.succeed(error._tag === "AddressNotFound" || error._tag === "AmbiguousAddress" ? missed : failed)
    })
  )

/**
 * One latch for the whole file (`LiveRefusal`): every entry is asked at one host, `MijnAfvalwijzerConfig.HOST` (the
 * SDK's only host, never taken from an entry; the oracle asks it too). Its first 403 or 429, or three homes in a row
 * it could not be reached for (a timeout or a connection failure), stops every municipality for the rest of the file.
 * Every other answer resets the count: a page, the site's "unknown address", a 404 for a spelling the site does not
 * route, another status, a page no reader can read. The site has never answered 403 or 429 for one address
 * (VERIFICATION.md records none).
 */
export const siteLatch: LiveRefusal.Latch = LiveRefusal.makeLatch(`MijnAfvalwijzer at ${new URL(MijnAfvalwijzerConfig.HOST).hostname}`)

const count = (outcomes: ReadonlyArray<Outcome>, outcome: Outcome) => Arr.filter(outcomes, (o) => o === outcome).length

/**
 * Asks about `samples` random addresses in a municipality; returns counts only. `progress` gets the counts of the
 * homes judged so far after each one (`LiveSample.judgeEach`), so a first sample cut off still says how far it got.
 * No redraw: a recheck, and the offline tests of the host's latch.
 */
export const sample = (
  deployment: Registry.Entry,
  code: string,
  samples: number,
  progress: (sofar: Tally) => void = () => {},
  /** The host's latch: every home is asked through it. */
  latch: LiveRefusal.Latch = siteLatch
): Effect.Effect<Tally, SampleError, SampleServices> => sampleWith(deployment, code, samples, progress, latch, false)

/**
 * The live test's first sample of a night: {@link sample}, and where `Redraw.CAP` applies, when none of the night's
 * homes has next year's days nor breaks a rule, one more random home at a time, judged like the others and counted in
 * the same tally, until one has them or the cap is reached (see `redraw.ts`).
 */
export const nightSample = (
  deployment: Registry.Entry,
  code: string,
  samples: number,
  progress: (sofar: Tally) => void = () => {},
  latch: LiveRefusal.Latch = siteLatch
): Effect.Effect<Tally & RedrawCounts, SampleError, SampleServices> =>
  sampleWith(deployment, code, samples, progress, latch, true)

type SampleError = Effect.Error<ReturnType<typeof sampleWith>>
type SampleServices = Effect.Services<ReturnType<typeof sampleWith>>

const sampleWith = (
  deployment: Registry.Entry,
  code: string,
  samples: number,
  progress: (sofar: Tally) => void,
  latch: LiveRefusal.Latch,
  redraw: boolean
) =>
  Effect.gen(function*() {
    const seen: Array<string> = []
    const partial = Arr.some(deployment.unlisted ?? [], (u) => u.municipality.code === code)
    const sampled = yield* LiveSample.randomAddresses({ code }, samples)
    const fidelity: Array<string> = []
    const typeFidelity: Array<string> = []
    const notTyped: Array<string> = []
    const shortTypes: Array<string> = []
    const stopped: Array<ReadonlyArray<string>> = []
    const uncarriedShown: Array<ReadonlyArray<string>> = []
    const paper: Array<Tynaarlo.PaperShape> = []
    const tallyOf = (retried: ReadonlyArray<CoreTesting.Retried<Outcome>>, judged: ReadonlyArray<LiveSample.Sampled>): Tally => {
      const outcomes = CoreTesting.outcomesOf(retried)
      // In Tynaarlo only, pages whose heading names no town and which have no calendar are set apart (bounded in `strict`).
      const { failed, noTownPages } = Tynaarlo.splitFailed(code, Arr.filter(outcomes, (o) => o.startsWith("failed:")))
      return {
        tried: outcomes.length,
        withSuffix: Arr.filter(judged, (x) => x.hasSuffix).length,
        nextYear: count(outcomes, "nextYear"),
        thisYearOnly: count(outcomes, "thisYearOnly"),
        stoppedTypes: CoreTesting.countStopped(stopped),
        uncarriedShown: Arr.filter(uncarriedShown, Arr.isReadonlyArrayNonEmpty).length,
        noSchedule: count(outcomes, "noSchedule"),
        elsewhere: count(outcomes, "elsewhere"),
        missedPlain: count(outcomes, "missedPlain"),
        missedSuffix: count(outcomes, "missedSuffix"),
        notListed: count(outcomes, "notListed"),
        notListedButShown: count(outcomes, "notListedButShown"),
        failed,
        noTownPages,
        ...Tynaarlo.countPaper(paper),
        flaky: CoreTesting.flakyOf(retried),
        unknownPairs: Arr.dedupe(seen),
        thisYearOnlyTypes: Arr.dedupe(shortTypes),
        sameDaysAsPublished: Arr.filter(fidelity, (f) => f === "same").length,
        differentDays: Arr.filter(fidelity, (f) => f !== "same"),
        sameTypesAsPublished: Arr.filter(typeFidelity, (f) => f === "same").length,
        differentTypes: Arr.filter(typeFidelity, (f) => f !== "same"),
        labelsNotTyped: Arr.dedupe(notTyped)
      }
    }
    const ask = (s: LiveSample.Sampled) => {
      const classified = latch.ask(classify(deployment, s, seen, fidelity, typeFidelity, notTyped, shortTypes, stopped, uncarriedShown, paper))
      // No pause once the host is stopped: nothing more is asked of it.
      return partial ? Effect.tap(classified, () => latch.halted() ? Effect.void : Effect.sleep(PARTIAL_PACE)) : classified
    }
    // A partial entry asks up to about eight requests per address (the draw, the page, the register, every spelling):
    // one address at a time, with a pause after each, keeps it near one request a second.
    const night = yield* LiveSample.judgeEach(
      sampled,
      ask,
      (retried, judged) => ({ retried, judged, tally: tallyOf(retried, judged) }),
      (sofar) => progress(sofar.tally),
      partial ? 1 : 2
    )
    const cap = redraw ? Redraw.CAP[code] : undefined
    if (cap === undefined) return night.tally
    // Every home so far, the night's own first: a redrawn home joins them, so it is counted and judged like them.
    const retried = [...night.retried]
    const judged = [...night.judged]
    // The night's own homes are judged two at a time, so whether a rule broke is read from their tally as a whole.
    const keptFirst = Redraw.kept(night.tally, code)
    const first = Arr.map(night.retried, (r) => ({ outcome: r.outcome, faithful: keptFirst }))
    const next = Effect.gen(function*() {
      const drawn = yield* LiveSample.randomAddresses({ code }, 1)
      const one = yield* Effect.forEach(drawn, ask)
      retried.push(...one)
      judged.push(...drawn)
      const sofar = tallyOf(retried, judged)
      progress(sofar)
      // The homes before it kept every rule, so a rule broken now is this home's.
      return { outcome: one[0]?.outcome ?? "failed:no home drawn", faithful: one.length === 1 && Redraw.kept(sofar, code) }
    })
    const redrawn = yield* Redraw.forNight(code, first, next)
    // Its cap on every night; on a night it ran, the homes it added and why it stopped (`scripts/live-signals.ts`).
    const all: Tally & RedrawCounts = {
      ...tallyOf(retried, judged),
      redrawCap: cap,
      ...(redrawn === undefined ? {} : { redrawn: redrawn.homes.length, redrawStop: redrawn.stop })
    }
    return all
  })

/** One sample's counts (`sample`): counts and lists of tags; never an address. */
export interface Tally {
  readonly tried: number
  readonly withSuffix: number
  readonly nextYear: number
  readonly thisYearOnly: number
  readonly stoppedTypes: Readonly<Record<string, number>>
  /** Homes with a day of a type the entry declares its calendar does not carry (`uncarried`): must be 0. */
  readonly uncarriedShown: number
  readonly noSchedule: number
  readonly elsewhere: number
  readonly missedPlain: number
  readonly missedSuffix: number
  readonly notListed: number
  readonly notListedButShown: number
  readonly failed: ReadonlyArray<string>
  /** Tynaarlo only: pages whose heading names no town and which have no calendar (`tynaarlo.ts`); 0 elsewhere. */
  readonly noTownPages: number
  /** Homes by the shape of their paper days (`tynaarlo.ts`), measured for Tynaarlo's admission. */
  readonly paperBothYears: number
  readonly paperThisYearOnly: number
  readonly paperNextYearOnly: number
  readonly paperNone: number
  readonly flaky: ReadonlyArray<string>
  readonly unknownPairs: ReadonlyArray<string>
  readonly thisYearOnlyTypes: ReadonlyArray<string>
  readonly sameDaysAsPublished: number
  readonly differentDays: ReadonlyArray<string>
  /** Homes whose every day Kliko shows under the bins the page names (`typesVerdict`). */
  readonly sameTypesAsPublished: number
  readonly differentTypes: ReadonlyArray<string>
  /** Dated `code|label` pairs the oracle cannot read (the collector's words): their days are compared, their bins not. */
  readonly labelsNotTyped: ReadonlyArray<string>
}

/** What a night's first sample adds where the redraw applies (`nightSample`, `redraw.ts`). */
export interface RedrawCounts {
  /** The redraw's cap of homes in all, reported every night. */
  readonly redrawCap?: number
  /** On a night the redraw ran: the homes it added (counted in every `Tally` field too) and why it stopped. */
  readonly redrawn?: number
  readonly redrawStop?: Redraw.Stop
}

