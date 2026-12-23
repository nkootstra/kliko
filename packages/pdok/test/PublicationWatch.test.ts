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
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import { TestClock } from "effect/testing"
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

/**
 * Runs a watch that wants `homes` homes judged (all of `judgements` by default); each probe answers the next
 * judgement, or fails on "fail". `calls` counts the probes made.
 */
const calls = { count: 0 }
const run = (judgements: ReadonlyArray<PublicationWatch.Judgement | "fail">, total = 1, homes = judgements.length) =>
  Effect.gen(function*() {
    const queue = [...judgements]
    calls.count = 0
    return yield* PublicationWatch.probe({
      area: { code: "9999" },
      homes,
      pace: "0 millis",
      probeTimeout: PublicationWatch.rawRequests(1),
      probe: () => {
        calls.count++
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
  it.effect("counts each home's judgement, and stops once enough homes are judged", () =>
    Effect.gen(function*() {
      const found = yield* run(["notYet", "unjudged", "notYet", "notYet", "notYet"], 1, 3)
      assert.deepStrictEqual(found, counts({ asked: 4, notYet: 3, unjudged: 1 }))
      assert.strictEqual(PublicationWatch.verdict(found), "notYet")
      assert.strictEqual(calls.count, 4, "no fifth home: three were judged")
    }))

  it.effect("draws past homes with nothing to judge until enough are judged, a published one among them", () =>
    Effect.gen(function*() {
      const found = yield* run(["unjudged", "unjudged", "unjudged", "unjudged", "published", "unjudged", "notYet", "notYet"], 1, 2)
      assert.deepStrictEqual(found, counts({ asked: 7, published: 1, notYet: 1, unjudged: 5 }))
      assert.strictEqual(PublicationWatch.verdict(found), "due")
    }))

  it.effect("could not judge only after its draws ran out: five per home wanted", () =>
    Effect.gen(function*() {
      const found = yield* run(Arr.makeBy(30, (): PublicationWatch.Judgement => "unjudged"), 1, 4)
      assert.strictEqual(calls.count, 4 * PublicationWatch.DRAWS_PER_HOME)
      assert.deepStrictEqual(found, counts({ asked: 20, unjudged: 20 }))
      assert.strictEqual(PublicationWatch.verdict(found), "unjudged")
      assert.include(PublicationWatch.message("unjudged", found, "unused"), "0 of 20 homes had a calendar to judge")
    }))

  it.effect("keeps a failed probe as its tag alone, never its message, and asks no more homes after it", () =>
    Effect.gen(function*() {
      const found = yield* run(["notYet", "fail", "notYet", "notYet"])
      assert.deepStrictEqual(found, counts({ asked: 2, notYet: 1, failed: ["ProbeFailed"] }))
      assert.strictEqual(calls.count, 2)
      assert.strictEqual(PublicationWatch.verdict(found), "unjudged")
      const message = PublicationWatch.message(PublicationWatch.verdict(found), found, "unused")
      assert.notInclude(message, "0000ZZ")
      assert.include(message, "could not judge")
    }))

  it.effect("a draw PDOK refuses keeps its status, ends the watch and never counts as not yet", () =>
    Effect.gen(function*() {
      // A home judged, then PDOK answers 429.
      const asked = { count: 0 }
      const refusing = HttpClient.make((request, url) => {
        asked.count++
        const rows = Number(url.searchParams.get("rows"))
        const body = JSON.stringify({ response: { numFound: 1, start: 0, docs: rows === 0 ? [] : [{ postcode: "0000ZZ", huisnummer: 1 }] } })
        const status = asked.count <= 2 ? 200 : 429
        return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(status === 200 ? body : "", { status, headers: { "content-type": "application/json" } })))
      })
      const found = yield* PublicationWatch.probe({
        area: { code: "9999" },
        homes: 3,
        pace: "0 millis",
        probeTimeout: PublicationWatch.rawRequests(1),
        probe: () => Effect.succeed<PublicationWatch.Judgement>("notYet")
      }).pipe(Effect.provideService(HttpClient.HttpClient, refusing), Effect.ensuring(LiveSample.resetRefusal))
      assert.deepStrictEqual(found, counts({ asked: 2, notYet: 1, failed: ["SampleFailed HTTP 429"] }))
      assert.strictEqual(asked.count, 3, "nothing asked after the refusal")
      assert.strictEqual(PublicationWatch.verdict(found), "unjudged")
    }))

  it.effect("a municipality PDOK has no address for cannot be judged, and is asked once", () =>
    Effect.gen(function*() {
      const found = yield* run(["notYet", "notYet"], 0)
      assert.deepStrictEqual(found, counts({ asked: 1, failed: ["SampleFailed"] }))
      assert.strictEqual(PublicationWatch.verdict(found), "unjudged")
    }))
})

describe("PublicationWatch's time limits", () => {
  const watchOf = (probe: () => Effect.Effect<PublicationWatch.Judgement>) =>
    PublicationWatch.probe({ area: { code: "9999" }, homes: 4, pace: "0 millis", probeTimeout: Duration.seconds(30), probe }).pipe(
      Effect.provideService(HttpClient.HttpClient, pdok(1))
    )

  it.effect("a probe that runs past its plan's limit fails as TimeoutError and ends the watch", () =>
    Effect.gen(function*() {
      const fiber = yield* Effect.forkChild(watchOf(() => Effect.never))
      yield* TestClock.adjust("30 seconds")
      const found = yield* Fiber.join(fiber)
      assert.deepStrictEqual(found, counts({ asked: 1, failed: ["TimeoutError"] }))
      assert.strictEqual(PublicationWatch.verdict(found), "unjudged")
    }))

  it.effect("a probe that succeeds within its limit, after its own retry, is judged", () =>
    Effect.gen(function*() {
      // As an SDK lookup whose first attempt hangs to its 10 s timeout and whose retry answers 9 s later.
      const fiber = yield* Effect.forkChild(watchOf(() => Effect.as(Effect.sleep("29 seconds"), "notYet")))
      yield* TestClock.adjust("29 seconds")
      yield* TestClock.adjust("29 seconds")
      yield* TestClock.adjust("29 seconds")
      yield* TestClock.adjust("29 seconds")
      const found = yield* Fiber.join(fiber)
      assert.deepStrictEqual(found, counts({ asked: 4, notYet: 4 }))
    }))

  it("an SDK lookup ends within three of its attempts' timeouts: the first, a retry window, the last", () => {
    assert.strictEqual(Duration.toMillis(PublicationWatch.sendBound("10 seconds")), 30_000)
  })

  it("a PDOK draw may take four tries of two requests at PDOK's own request timeout", () => {
    assert.strictEqual(Duration.toMillis(PublicationWatch.PDOK_DRAW), 4 * 2 * 5_000)
  })

  it("one draw's limit is the PDOK draw, the probe and the pace", () => {
    const raw = PublicationWatch.rawRequests(1)
    assert.strictEqual(Duration.toMillis(PublicationWatch.drawLimit({ homes: 4, pace: "2 seconds", probeTimeout: raw })), 40_000 + 10_000 + 2_000)
    assert.strictEqual(Duration.toMillis(PublicationWatch.drawLimit({ homes: 4, probeTimeout: raw })), 51_000, "the default pace, 1 second")
  })

  it("a watch's worst case is its wanted homes' draws at their limits, however many draws it may make", () => {
    const raw = PublicationWatch.rawRequests(1)
    assert.strictEqual(Duration.toMillis(PublicationWatch.worstCase({ homes: 4, pace: "2 seconds", probeTimeout: raw })), 4 * 52_000)
    assert.strictEqual(Duration.toMillis(PublicationWatch.worstCase({ homes: 2, pace: "2 seconds", probeTimeout: raw })), 2 * 52_000)
    assert.strictEqual(Duration.toMillis(PublicationWatch.worstCase({ homes: 4, maxDraws: 40, probeTimeout: raw })), 4 * 51_000)
  })

  it.effect("a watch draws past its wanted homes only while the next draw at its limits ends within its time", () =>
    Effect.gen(function*() {
      // Two homes wanted, a draw's limit 70 s (PDOK 40 s, probe 30 s, no pace): 140 s in all. Each probe takes
      // 30 s and judges nothing: draws start at 0, 30 and 60 s (60 + 70 <= 140), and none at 90 s (90 + 70 > 140).
      const fiber = yield* Effect.forkChild(
        PublicationWatch.probe({
          area: { code: "9999" },
          homes: 2,
          pace: "0 millis",
          probeTimeout: Duration.seconds(30),
          probe: () => Effect.as(Effect.sleep("30 seconds"), "unjudged")
        }).pipe(Effect.provideService(HttpClient.HttpClient, pdok(1)))
      )
      yield* TestClock.adjust("30 seconds")
      yield* TestClock.adjust("30 seconds")
      yield* TestClock.adjust("30 seconds")
      const found = yield* Fiber.join(fiber)
      assert.deepStrictEqual(found, counts({ asked: 3, unjudged: 3 }))
      assert.strictEqual(PublicationWatch.verdict(found), "unjudged")
    }))

  it("a test's limit covers its watches one after another, and 10 seconds more", () => {
    const raw = PublicationWatch.rawRequests(2)
    assert.strictEqual(
      PublicationWatch.testTimeout({ homes: 2, pace: "2 seconds", probeTimeout: raw }, { homes: 4, pace: "2 seconds", probeTimeout: raw }),
      10_000 + 2 * 62_000 + 4 * 62_000
    )
  })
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
