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
import { Address, Calendar, Municipality, PickupType, PlainDate, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import { Pdok } from "@kliko/pdok"
import { LiveOutcome, LiveSample, PublicationWatch } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Schema from "effect/Schema"
import { collectors, collectorsFor, Deployment, Opzet, OpzetPickupType, toUnavailable } from "../src/index.ts"
import { aloneBeforeStart, deploymentsFor, handedOver, windowOf } from "./liveStart.ts"
import { judge, judgementMessage } from "./judge.ts"
import { TOLERATES_ONE_IN_30 } from "./tolerance.ts"
import { latchOf, RawEntry, RawStream, sample, type SampleTally } from "./liveClassify.ts"
import { judgeUndated } from "./undated.ts"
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
 * Dated streams seen live and left unmapped on purpose: their own text doesn't say whether they are
 * put out or brought in. Kliko shows them as "check with your collector", never as a bin. Anything new
 * fails the check until a rule in `Deployment.ts` covers it, decided from the stream's own text.
 */
const KNOWN_UNMAPPED: ReadonlyArray<string> = [
  "peelenmaas:Oud ijzer", // clubs may collect it; the text doesn't say at the door
  "alphenaandenrijn:Restafval" // the underground-container icon, but its text also covers a bin put out
]

/**
 * Streams that must stay undated, because a rule in `Deployment.ts` would show their days under another stream's
 * meaning. Sliedrecht's `container-ondergronds-rest` is `GREY` for "Restafval", the minicontainer round; the older
 * "Restafval: graag zo min mogelijk" under the same icon was undated in every home surveyed (18 December 2026). If it
 * is ever dated, its days would show silently as a grey bin to put out: fail, and decide from its own text.
 */
const MUST_STAY_UNDATED: ReadonlyArray<{ readonly deployment: string; readonly startsWith: string }> = [
  { deployment: "sliedrecht", startsWith: "Restafval:" }
]

/** Fails when a home here has a day in a stream that must stay undated. */
export const guardUndated = (deployment: string, datedStreams: ReadonlyArray<string>) =>
  assert.deepStrictEqual(
    Arr.filter(datedStreams, (title) =>
      Arr.some(MUST_STAY_UNDATED, (g) => g.deployment === deployment && title.toLowerCase().startsWith(g.startsWith.toLowerCase()))),
    [],
    "no stream that must stay undated has a day (see MUST_STAY_UNDATED)"
  )

describe("guardUndated", () => {
  it("fails when Sliedrecht dates its older residual stream", () =>
    assert.throws(() => guardUndated("sliedrecht", ["Restafval", "Restafval: graag zo min mogelijk"]), "must stay undated"))

  it("passes the minicontainer round, and the same title elsewhere", () => {
    guardUndated("sliedrecht", ["Restafval", "GFT daar kun je wat mee!"])
    guardUndated("alphenaandenrijn", ["Restafval: graag zo min mogelijk"])
  })
})

type Tally = Effect.Success<ReturnType<typeof sample>>


/** `KLIKO_LIVE_SAMPLES` homes per municipality (6 nightly, 30 or more to admit): read here too, for the tests' timeouts. */
const SAMPLES = Number(process.env["KLIKO_LIVE_SAMPLES"] ?? "4")

/** The first sample's time limit, growing with the sample (`LiveSample.firstLimit`: 180 s for six homes); a recheck gets its own. */
const FIRST_LIMIT = LiveSample.firstLimit(SAMPLES)
const RECHECK_LIMIT = LiveSample.recheckLimit(5_000)

/** Every rule but next year's calendar (see `judge.ts`): these fail at once, on the first sample and on a recheck. */
export const strict = (tally: Pick<Tally, "failed" | "differentDays" | "differentTypes" | "unknownTypes" | "elsewhere">) => {
  assert.deepStrictEqual(tally.failed, [], "no lookup failed")
  assert.deepStrictEqual(tally.differentDays, [], "Kliko shows exactly the days the deployment publishes")
  assert.deepStrictEqual(tally.differentTypes, [], "Kliko shows each day under the bins the deployment publishes")
  assert.deepStrictEqual(Arr.difference(tally.unknownTypes, KNOWN_UNMAPPED), [], "every dated stream is mapped or known")
  // One municipality, one collector: an address here that Kliko routes to another collector is a registry fault.
  assert.strictEqual(tally.elsewhere, 0, "no address resolves at another collector")
}

describe("strict", () => {
  const clean = { failed: [], differentDays: [], differentTypes: [], unknownTypes: [], elsewhere: 0 }

  it("passes a clean sample", () => strict(clean))

  it("fails when Kliko shows a day under another bin than the deployment publishes", () =>
    assert.throws(() => strict({ ...clean, differentTypes: ["differs:1 missing, 1 extra"] }), "under the bins the deployment publishes"))

  it("fails when an address resolves at another collector", () =>
    assert.throws(() => strict({ ...clean, elsewhere: 1 }), "no address resolves at another collector"))
})

/** The earliest and latest of the rounds' `lastPickup` ranges, as one range again. */
const spanOf = (days: ReadonlyArray<string>): Array<string> =>
  days.length > 0 ? [Arr.reduce(days, "9999", (a, b) => b < a ? b : a), Arr.reduce(days, "", (a, b) => b > a ? b : a)] : []

/**
 * One block per hostname, the municipalities within a block one after another, exactly as before; the
 * blocks run side by side, at most two at a time (`maxConcurrency: 2` in this package's
 * `vitest.config.ts`). The hostnames are not separate servers: on 17 December 2026 Opzet's 30 hostnames
 * resolved to 8 addresses, 14 of them to one. So a shared server sees at most two lookups at once,
 * never more; the night's span shrinks to about half the file's sequential time, or its longest host (HVC).
 */
export const hostBlocks = <D extends { readonly host: string; readonly id: string }, M>(
  cases: ReadonlyArray<readonly [D, M]>
): ReadonlyArray<{ readonly name: string; readonly cases: ReadonlyArray<readonly [D, M]> }> =>
  Arr.sort(
    Arr.map(Object.values(Arr.groupBy(cases, ([deployment]) => deployment.host)), (group) => ({
      name: Arr.join(Arr.dedupe(Arr.map(group, ([deployment]) => deployment.id)), ", "),
      cases: group
    })),
    // The largest first, so the longest host starts at once.
    Order.mapInput(Order.Number, (block: { readonly cases: ReadonlyArray<unknown> }) => -block.cases.length)
  )

describe("hostBlocks", () => {
  const d = (id: string, host: string) => ({ id, host })
  const a = d("a", "https://a.test")
  const b = d("b", "https://b.test")
  const c = d("c", "https://c.test")
  const cases = [[a, 1], [b, 1], [a, 2], [c, 1], [b, 2], [a, 3]] as const

  it("keeps every case once, one block per host, each host's cases in their order", () => {
    const blocks = hostBlocks(cases)
    assert.deepStrictEqual(Arr.map(blocks, (block) => block.name), ["a", "b", "c"])
    assert.deepStrictEqual(Arr.map(blocks, (block) => Arr.map(block.cases, ([deployment, n]) => `${deployment.host}#${n}`)), [
      ["https://a.test#1", "https://a.test#2", "https://a.test#3"],
      ["https://b.test#1", "https://b.test#2"],
      ["https://c.test#1"]
    ])
  })

  it("never puts one host in two blocks, whatever the deployments' ids", () => {
    const twin = d("twin", "https://a.test")
    const blocks = hostBlocks([[a, 1], [twin, 2], [b, 1]])
    assert.deepStrictEqual(Arr.map(blocks, (block) => block.name), ["a, twin", "b"])
  })

  it("covers every served municipality of the registry exactly once", () => {
    const served = Arr.flatMap(Deployment.deployments, (deployment) => Arr.map(deployment.served, (m) => [deployment, m] as const))
    const blocks = hostBlocks(served)
    assert.strictEqual(Arr.reduce(blocks, 0, (n, block) => n + block.cases.length), served.length)
    assert.strictEqual(Arr.dedupe(Arr.map(blocks, (block) => block.cases[0]?.[0].host)).length, blocks.length)
  })
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: every served municipality", () => {
  const cases = Arr.flatMap(Deployment.deployments, (deployment) => Arr.map(deployment.served, (m) => [deployment, m] as const))

  Arr.map(hostBlocks(cases), (block) =>
    describe(block.name, { concurrent: true }, () => {
      it.live.each(Arr.map(block.cases, ([deployment, municipality]) => ({ deployment, municipality })))("$deployment.id: $municipality.name", ({ deployment, municipality }) =>
        Effect.gen(function*() {
          const samples = yield* LiveSample.samplesWanted
          // A deployment that starts here later, after another deployment, is asked alone until its first day.
          const today = yield* PlainDate.today()
          // Past its last day here the municipality is routed elsewhere: due, not sampled.
          const window = windowOf(deployment, municipality)
          const over = handedOver(window, today)
          // A dated handover is a line in the summary: not yet until its last day has passed, then switched, never due.
          // The handover stays in the registry, so a past day before the switch is never the next collector's answer.
          const handover = { watch: `${deployment.id} hands ${municipality.name} over after ${Option.getOrElse(window.lastDay, () => "")}`, code: municipality.code }
          if (Option.isSome(over)) return PublicationWatch.switched(handover)
          if (Option.isSome(window.lastDay)) PublicationWatch.remind({ ...handover, due: false })
          const preview = aloneBeforeStart(Deployment.deployments, deployment, municipality, today)
          // The first sample and any recheck ask through the same stack, so dated switches are honoured in both.
          const ask = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
            effect.pipe(Effect.provide(stackOver(collectorsFor(deploymentsFor(Deployment.deployments, deployment, municipality, today)))))
          // Cut off, it writes the homes judged so far, marked incomplete, and fails (`LiveSample.firstSample`).
          const tally = yield* LiveSample.firstSample(
            samples,
            FIRST_LIMIT,
            (progress: (sofar: SampleTally) => void) => ask(sample(deployment, municipality, samples, Option.none(), progress)),
            (line) => LiveSample.report({ deployment: deployment.id, code: municipality.code, preview, ...line })
          )
          // Counts only: one JSON line per municipality (and one per recheck), for VERIFICATION.md and the nightly summary.
          LiveSample.report({ deployment: deployment.id, code: municipality.code, preview, ...tally })
          strict(tally)
          guardUndated(deployment.id, tally.datedStreams)
          const tolerates = Arr.contains(TOLERATES_ONE_IN_30, deployment.id)
          const first = judge({ asked: samples, ...tally }, "first", tolerates)
          if (first !== "recheck") return assert.strictEqual(first, "pass", judgementMessage(first, tolerates))
          const rounds = yield* ask(LiveSample.recheckSample((n) => sample(deployment, municipality, n))).pipe(Effect.timeout(RECHECK_LIMIT))
          // Combining rounds joins their `lastPickup` ranges; it is one range again here.
          const recheck = { ...rounds, lastPickup: spanOf(rounds.lastPickup) }
          LiveSample.report({ deployment: deployment.id, code: municipality.code, preview, recheck: true, ...recheck })
          strict(recheck)
          guardUndated(deployment.id, recheck.datedStreams)
          const verdict = judge({ asked: LiveSample.RECHECK_DRAWS, ...recheck }, "recheck", tolerates)
          assert.strictEqual(verdict, "pass", judgementMessage(verdict, tolerates))
        }).pipe(Effect.provide(sdk)), { timeout: FIRST_LIMIT + RECHECK_LIMIT + 10_000, concurrent: false })
    }))
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: dated starts", () => {
  // Once a first day has passed, the switch has happened: listed as switched, never due. The entry stays, so a past
  // day before it stays a gap (`Testing.startsPassed`).
  it.live("dated starts: listed, and kept once the first day has passed", () =>
    Effect.gen(function*() {
      const passed = CoreTesting.startsPassed(yield* collectors, yield* PlainDate.today())
      Arr.forEach(passed, (start) => PublicationWatch.switched({ watch: `Opzet start in ${start}`, code: "" }))
    }).pipe(Effect.provide(sdk)))
})

/** Each `undated` icon, per served municipality: answered as "not published" while undated, "due" once dated. */
const undatedCases = Arr.flatMap(Deployment.deployments, (deployment) =>
  Arr.flatMap(deployment.undated, (icon) => Arr.map(deployment.served, (m) => [deployment, m, icon] as const)))

// Skipped while no deployment lists one: a suite without tests fails the run.
describe.skipIf(process.env["KLIKO_LIVE"] !== "1" || undatedCases.length === 0)("live: streams listed as not dated yet", () => {
  it.live.each(Arr.map(undatedCases, ([deployment, municipality, icon]) => ({ deployment, municipality, icon })))("$deployment.id: $municipality.name, $icon not dated yet", ({ deployment, municipality, icon }) =>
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
      // A home that lists the stream undated but gets no note is a bug, not "not yet": a failure, by name, asserted
      // before the "due" reminder (`judgeUndated`), so the summary never files it as due.
      const counts: PublicationWatch.Counts = {
        asked: tally.tried,
        published: tally.dated,
        notYet: tally.noted,
        unjudged: tally.absent + tally.notAnswered,
        failed: Arr.filter(outcomes, (o) => o === "missing")
      }
      PublicationWatch.report({ watch: `${deployment.id} ${icon} dated`, code: municipality.code, counts, verdict: PublicationWatch.verdict(counts) })
      judgeUndated(tally, deployment.id, icon)
    }).pipe(Effect.provide(stackOver(collectorsFor([deployment])))), 180_000)
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1" || candidates.length === 0)("live: candidate municipalities", () => {
  it.live.each(Arr.map(candidates, ([deployment, code]) => ({ deployment, code })))("$deployment.id: candidate $code", ({ deployment, code }) => {
    // Only the candidate: the deployment's own handovers and starts name municipalities this survey does not serve.
    const candidate: Deployment.Deployment = { ...deployment, served: [Municipality.make(code, code)], excluded: [], handovers: [], starts: [] }
    return Effect.gen(function*() {
      const samples = yield* LiveSample.samplesWanted
      // A survey of 30 or more homes outlasted a fixed 180 s; cut off, it writes how far it got, marked incomplete.
      const tally = yield* LiveSample.firstSample(
        samples,
        FIRST_LIMIT,
        (progress) => sample(candidate, Municipality.make(code, code), samples, Option.none(), progress),
        (line) => LiveSample.report({ deployment: deployment.id, code, candidate: true, ...line })
      )
      LiveSample.report({ deployment: deployment.id, code, candidate: true, ...tally })
    }).pipe(Effect.provide(stackOver(collectorsFor([candidate]))))
  }, FIRST_LIMIT + 10_000)
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: excluded municipalities", () => {
  const servedCodes = Arr.flatMap(Deployment.deployments, (d) => Arr.map(d.served, (m) => m.code))
  const cases = Arr.flatMap(Deployment.deployments, (deployment) => Arr.map(deployment.excluded, (e) => [deployment, e.municipality] as const))

  it.live.each(Arr.map(cases, ([deployment, municipality]) => ({ deployment, municipality })))("$deployment.id: $municipality.name never reaches the deployment that leaves it out", ({ deployment, municipality }) =>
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

/** Homes asked each night per partly published municipality: enough to find one still waiting where many do. */
const PARTLY_HOMES = 4

/** The watch's first draw: four homes, whatever `KLIKO_LIVE_SAMPLES` says, so 180 s as before. */
const WATCH_LIMIT = LiveSample.firstLimit(PARTLY_HOMES)

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: partly published municipalities", () => {
  const cases = Arr.flatMap(Watches.PARTLY_PUBLISHED, (w) =>
    Option.match(Arr.findFirst(Deployment.deployments, (d) => d.id === w.deployment), {
      onNone: () => [],
      onSome: (d) => Arr.map(Arr.filter(d.excluded, (e) => e.municipality.code === w.code), (e) => [d, e.municipality, w.year] as const)
    }))

  it("every watched municipality is still left out at its deployment", () => assert.strictEqual(cases.length, Watches.PARTLY_PUBLISHED.length))

  // Asked at the deployment alone, like a candidate. See Watches.partlyCounts: not yet while any home waits.
  it.live.each(Arr.map(cases, ([deployment, municipality, year]) => ({ deployment, municipality, year })))("$deployment.id: $municipality.name not due while a home waits for its calendar", ({ deployment, municipality, year }) => {
    const candidate: Deployment.Deployment = { ...deployment, served: [municipality], excluded: [], handovers: [], starts: [] }
    // A home with no pickups left is judged by the deployment's calendar for the year before the one it waits for.
    const draw = (n: number) => sample(candidate, municipality, n, Option.some(year - 1))
    return Effect.gen(function*() {
      const first = yield* draw(PARTLY_HOMES).pipe(Effect.timeout(WATCH_LIMIT))
      LiveSample.report({ deployment: deployment.id, code: municipality.code, stratum: `${year} partly published watch`, ...first })
      // Where few homes wait, four without one is luck as often as not: a clean four is judged again at 30 fresh homes, on those alone.
      const { counts, recheck, tally } = yield* PublicationWatch.recheckIfDue(first, Watches.gadCounts, draw).pipe(Effect.timeout(RECHECK_LIMIT))
      if (recheck) LiveSample.report({ deployment: deployment.id, code: municipality.code, stratum: `${year} partly published watch`, recheck: true, ...tally })
      const verdict = PublicationWatch.verdict(counts)
      PublicationWatch.report({ watch: `${deployment.id} ${year} for every home`, code: municipality.code, counts, verdict })
      assert.strictEqual(
        verdict,
        "notYet",
        PublicationWatch.message(
          verdict,
          counts,
          `no sampled ${municipality.name} home${recheck ? " in a recheck of fresh homes" : ""} still waits for ${year} at ${deployment.id}. ` +
            "Survey it at 30 under the full rule before serving it (see .github/live-check.md)",
          recheck ? LiveSample.RECHECK_HOMES : 1
        )
      )
    }).pipe(Effect.provide(stackOver(collectorsFor([candidate]))))
  }, WATCH_LIMIT + RECHECK_LIMIT + 10_000)
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: every deployment's own answers", () => {
  it.live.each(Deployment.deployments)("$id answers an unknown address with []", (deployment) =>
    Effect.gen(function*() {
      const api = (yield* Opzet).forDeployment(deployment)
      // 0000ZZ cannot exist: Dutch postcodes start at 1000.
      const query = yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" }))
      // Through the host's latch: asked only while the host answers, and its refusal or outage stops the host.
      const outcome = yield* latchOf(deployment).guard(
        Effect.flip(api.findAddresses(query)).pipe(
          Effect.map((error): string =>
            error._tag === "AddressNotFound" ? error._tag : LiveOutcome.failed(toUnavailable(deployment.name, error))),
          Effect.catch(() => Effect.succeed("failed:an address was found"))
        )
      )
      assert.strictEqual(outcome, "AddressNotFound")
    }).pipe(Effect.provide(sdk)), 30_000)
})
