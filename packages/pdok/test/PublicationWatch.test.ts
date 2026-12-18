/**
 * The live tests' publication watch, over an in-memory PDOK. No network; only
 * the fake postcode 0000ZZ and "Teststraat, Testdorp". The rule it guards: a
 * watch is "not yet" only when it judged a home, never on nothing.
 */
import { assert, describe, it } from "@effect/vitest"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import { LiveSample, PublicationWatch } from "../testing/index.ts"

// The shared sampler's draws: a fixed seed, so no test prints a random one.
process.env["KLIKO_LIVE_SEED"] ??= "1"

/** A PDOK holding one address, Teststraat 1 in Testdorp, or none. */
const pdok = (total: number) =>
  HttpClient.make((request, url) => {
    const rows = Number(url.searchParams.get("rows"))
    const docs = rows === 0 || total === 0 ? [] : [{ postcode: "0000ZZ", huisnummer: 1 }]
    const body = JSON.stringify({ response: { numFound: total, start: 0, docs } })
    return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(body, { status: 200, headers: { "content-type": "application/json" } })))
  })

class ProbeFailed extends Schema.TaggedError<ProbeFailed>()("ProbeFailed", { what: Schema.String }) {}

/** Runs a watch of `judgements.length` homes; each probe answers the next judgement, or fails on "fail". */
const run = (judgements: ReadonlyArray<PublicationWatch.Judgement | "fail">, total = 1) =>
  Effect.gen(function*() {
    const queue = [...judgements]
    return yield* PublicationWatch.probe({
      area: { code: "9999" },
      homes: judgements.length,
      pace: "0 millis",
      probe: () => {
        const next = queue.shift()
        return next === "fail" || next === undefined
          ? Effect.fail(new ProbeFailed({ what: "Teststraat 1, 0000ZZ Testdorp" }))
          : Effect.succeed(next)
      }
    }).pipe(Effect.provideService(HttpClient.HttpClient, pdok(total)))
  })

const counts = (c: Partial<PublicationWatch.Counts>): PublicationWatch.Counts => ({ asked: 0, published: 0, notYet: 0, unjudged: 0, failed: [], ...c })

describe("PublicationWatch.verdict", () => {
  it("is due as soon as one home shows it published, even beside a failed lookup", () => {
    assert.strictEqual(PublicationWatch.verdict(counts({ asked: 4, published: 1, notYet: 3 })), "due")
    assert.strictEqual(PublicationWatch.verdict(counts({ asked: 4, published: 1, failed: ["ProbeFailed"] })), "due")
  })

  it("is not yet only when enough homes were judged and nothing failed", () => {
    assert.strictEqual(PublicationWatch.verdict(counts({ asked: 4, notYet: 1, unjudged: 3 })), "notYet")
    assert.strictEqual(PublicationWatch.verdict(counts({ asked: 4, notYet: 2, unjudged: 2 }), 3), "unjudged")
    assert.strictEqual(PublicationWatch.verdict(counts({ asked: 4, notYet: 3, failed: ["ProbeFailed"] })), "unjudged")
  })

  it("never passes on nothing: no homes, all unjudged, or a minimum of zero", () => {
    assert.strictEqual(PublicationWatch.verdict(counts({})), "unjudged")
    assert.strictEqual(PublicationWatch.verdict(counts({ asked: 4, unjudged: 4 })), "unjudged")
    assert.strictEqual(PublicationWatch.verdict(counts({}), 0), "unjudged")
  })
})

describe("PublicationWatch.controlled", () => {
  const watch = counts({ asked: 4, notYet: 3, unjudged: 1 })

  it("keeps the counts when the control was judged", () => {
    assert.deepStrictEqual(PublicationWatch.controlled(watch, counts({ asked: 2, notYet: 1, unjudged: 1 })), watch)
  })

  it("judges no home when the control could not be judged, or failed", () => {
    const none = counts({ asked: 4, unjudged: 4 })
    assert.deepStrictEqual(PublicationWatch.controlled(watch, counts({ asked: 2, unjudged: 2 })), none)
    assert.deepStrictEqual(PublicationWatch.controlled(watch, counts({ asked: 2, notYet: 2, failed: ["ProbeFailed"] })), none)
    assert.strictEqual(PublicationWatch.verdict(PublicationWatch.controlled(watch, counts({}))), "unjudged")
  })

  it("is still due when a home shows it published, control or not", () => {
    assert.strictEqual(PublicationWatch.verdict(PublicationWatch.controlled(counts({ asked: 4, published: 1, notYet: 3 }), counts({}))), "due")
  })
})

describe("PublicationWatch.everyHome", () => {
  it("keeps the counts when no home waits and nothing failed", () => {
    const all = counts({ asked: 4, published: 3, unjudged: 1 })
    assert.deepStrictEqual(PublicationWatch.everyHome(all), all)
    assert.strictEqual(PublicationWatch.verdict(PublicationWatch.everyHome(all)), "due")
  })

  it("judges no published home while another waits: not yet, however many have it", () => {
    const some = PublicationWatch.everyHome(counts({ asked: 6, published: 5, notYet: 1 }))
    assert.deepStrictEqual(some, counts({ asked: 6, notYet: 1, unjudged: 5 }))
    assert.strictEqual(PublicationWatch.verdict(some), "notYet")
  })

  it("is never due beside a failed lookup, which could be the home that waits", () => {
    const failed = PublicationWatch.everyHome(counts({ asked: 4, published: 3, failed: ["ProbeFailed"] }))
    assert.strictEqual(PublicationWatch.verdict(failed), "unjudged")
  })
})

describe("PublicationWatch.recheckIfDue", () => {
  /** A tally as the Opzet watch keeps it: `lastYear` waits too (no pickups left after last year's days), uncounted by `nextYear`/`thisYearOnly`. */
  type T = { readonly tried: number; readonly nextYear: number; readonly thisYearOnly: number; readonly lastYear: number; readonly failed: ReadonlyArray<string> }
  const of = (nextYear: number, thisYearOnly: number, lastYear = 0): T => ({ tried: nextYear + thisYearOnly + lastYear, nextYear, thisYearOnly, lastYear, failed: [] })
  /** Each home's judgement, before `everyHome`. */
  const homeCounts = (t: T) => counts({ asked: t.tried, published: t.nextYear, notYet: t.thisYearOnly + t.lastYear, failed: t.failed })
  /** A draw that answers each call in turn and counts the calls and the homes asked for. */
  const draws = (answers: ReadonlyArray<T>) =>
    Effect.map(Ref.make<ReadonlyArray<number>>([]), (asked) => ({
      asked,
      draw: (samples: number) =>
        Effect.flatMap(Ref.getAndUpdate(asked, (xs) => [...xs, samples]), (xs) => Effect.succeed(answers[xs.length] ?? of(0, 0)))
    }))

  it.effect("keeps a first sample with a home waiting, and draws nothing more", () =>
    Effect.gen(function*() {
      const { asked, draw } = yield* draws([of(30, 0)])
      const got = yield* PublicationWatch.recheckIfDue(of(3, 1), homeCounts, draw)
      assert.deepStrictEqual([got.tally, got.recheck, PublicationWatch.verdict(got.counts)], [of(3, 1), false, "notYet"])
      assert.deepStrictEqual(yield* Ref.get(asked), [])
    }))

  it.effect("rechecks a clean first sample once at fresh homes, and judges on the recheck alone", () =>
    Effect.gen(function*() {
      const { asked, draw } = yield* draws([of(28, 2)])
      const got = yield* PublicationWatch.recheckIfDue(of(4, 0), homeCounts, draw)
      assert.isTrue(got.recheck)
      assert.deepStrictEqual(got.tally, of(28, 2), "the first four are not pooled in")
      assert.strictEqual(PublicationWatch.verdict(got.counts), "notYet")
      assert.deepStrictEqual(yield* Ref.get(asked), [LiveSample.RECHECK_HOMES])
    }))

  it.effect("is due only when the recheck is clean too, and never rechecks a recheck", () =>
    Effect.gen(function*() {
      const clean = yield* draws([of(30, 0)])
      const due = yield* PublicationWatch.recheckIfDue(of(4, 0), homeCounts, clean.draw)
      assert.strictEqual(PublicationWatch.verdict(due.counts), "due")
      assert.deepStrictEqual(yield* Ref.get(clean.asked), [LiveSample.RECHECK_HOMES], "one draw: 30 homes judged, no second recheck")
    }))

  it.effect("a recheck that judges fewer than 30 homes in its rounds could not judge, never due", () =>
    Effect.gen(function*() {
      // Three rounds of four published homes each (most draws without a calendar): 12 judged, all published.
      const short = yield* draws([of(4, 0), of(4, 0), of(4, 0)])
      const got = yield* PublicationWatch.recheckIfDue(of(4, 0), homeCounts, short.draw)
      assert.strictEqual((yield* Ref.get(short.asked)).length, LiveSample.RECHECK_ROUNDS, "a recheck stops after its rounds")
      assert.strictEqual(got.tally.nextYear, 12)
      assert.strictEqual(PublicationWatch.verdict(got.counts), "unjudged")
    }))

  it.effect("a short recheck that saw a home waiting is not yet, never could not judge", () =>
    Effect.gen(function*() {
      const short = yield* draws([of(3, 1), of(4, 0), of(4, 0)])
      const got = yield* PublicationWatch.recheckIfDue(of(4, 0), homeCounts, short.draw)
      assert.strictEqual((yield* Ref.get(short.asked)).length, LiveSample.RECHECK_ROUNDS)
      assert.strictEqual(PublicationWatch.verdict(got.counts), "notYet")
    }))

  it.effect("counts homes that wait after the year turns toward the 30, so the recheck stops when it has them", () =>
    Effect.gen(function*() {
      // After 1 January a home still waiting has no pickups left: `lastYear`, neither next year nor this year only.
      const turned = yield* draws([of(20, 0, 10), of(30, 0)])
      const got = yield* PublicationWatch.recheckIfDue(of(4, 0), homeCounts, turned.draw)
      assert.deepStrictEqual(yield* Ref.get(turned.asked), [LiveSample.RECHECK_HOMES], "30 homes judged in the first round: no second")
      assert.strictEqual(PublicationWatch.verdict(got.counts), "notYet")
    }))
})

describe("PublicationWatch.probe", () => {
  it.effect("counts each home's judgement", () =>
    Effect.gen(function*() {
      const found = yield* run(["notYet", "unjudged", "notYet", "notYet"])
      assert.deepStrictEqual(found, counts({ asked: 4, notYet: 3, unjudged: 1 }))
      assert.strictEqual(PublicationWatch.verdict(found), "notYet")
    }))

  it.effect("keeps a failed probe as its tag alone, never its message", () =>
    Effect.gen(function*() {
      const found = yield* run(["notYet", "fail"])
      assert.deepStrictEqual(found.failed, ["ProbeFailed"])
      assert.strictEqual(PublicationWatch.verdict(found), "unjudged")
      const message = PublicationWatch.message(PublicationWatch.verdict(found), found, "unused")
      assert.notInclude(message, "0000ZZ")
      assert.include(message, "could not judge")
    }))

  it.effect("a municipality PDOK has no address for cannot be judged", () =>
    Effect.gen(function*() {
      const found = yield* run(["notYet", "notYet"], 0)
      assert.deepStrictEqual(found, counts({ asked: 2, failed: ["SampleFailed", "SampleFailed"] }))
      assert.strictEqual(PublicationWatch.verdict(found), "unjudged")
    }))
})

describe("PublicationWatch.report", () => {
  it("writes one counts-only line with the watch's name and verdict", () => {
    const dir = mkdtempSync(join(tmpdir(), "kliko-watch-"))
    const file = join(dir, "report.jsonl")
    const before = process.env["KLIKO_LIVE_REPORT"]
    process.env["KLIKO_LIVE_REPORT"] = file
    const found = counts({ asked: 4, notYet: 3, unjudged: 1 })
    PublicationWatch.report({ watch: "Testdorp 2027", code: "9999", counts: found, verdict: PublicationWatch.verdict(found) })
    PublicationWatch.remind({ watch: "Testdorp moves", code: "9999", due: true })
    assert.strictEqual(PublicationWatch.cannotJudge({ watch: "Testdorp key", code: "9999" }), "unjudged")
    if (before === undefined) delete process.env["KLIKO_LIVE_REPORT"]
    else process.env["KLIKO_LIVE_REPORT"] = before
    const lines = Arr.map(Arr.filter(readFileSync(file, "utf8").split("\n"), (l) => l !== ""), (l) => JSON.parse(l))
    rmSync(dir, { recursive: true })
    assert.deepStrictEqual(lines, [
      { watch: "Testdorp 2027", code: "9999", verdict: "notYet", asked: 4, published: 0, notYet: 3, unjudged: 1, failed: [] },
      { watch: "Testdorp moves", code: "9999", verdict: "due" },
      { watch: "Testdorp key", code: "9999", verdict: "unjudged" }
    ])
  })
})
