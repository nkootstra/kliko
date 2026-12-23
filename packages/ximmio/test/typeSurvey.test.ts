import { assert, describe, it } from "@effect/vitest"
import * as Arr from "effect/Array"
import type * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as TestClock from "effect/testing/TestClock"
import {
  afterLookup,
  collect,
  type Days,
  type Home,
  type Lookup,
  MAX_DRAWS,
  MAX_REFUSALS_IN_A_ROW,
  MIN_BASELINE,
  profile,
  runVerdict,
  Stopped,
  tally,
  verdict
} from "./typeSurvey.ts"

const d = (key: string, ...dates: ReadonlyArray<string>): Days => ({ key, unverified: false, dates })

describe("type survey", () => {
  it("compares October to December of the year before with February on", () => {
    assert.strictEqual(profile([d("GREY", "2026-10-05", "2027-02-01"), d("PAPER", "2026-12-31", "2027-12-31")], 2027).outcome, "complete")
    assert.deepInclude(profile([d("GREY", "2026-10-05", "2027-03-01"), d("PAPER", "2026-11-02")], 2027), { outcome: "loseOne", lost: ["PAPER"] })
    // January alone is not the year: Reinis published some homes only through 9 January 2027.
    assert.strictEqual(profile([d("PAPER", "2026-11-02", "2027-01-09"), d("PACKAGES", "2026-12-01")], 2027).outcome, "none")
    assert.strictEqual(profile([d("GREY", "2026-09-30", "2027-01-31")], 2027).outcome, "outside")
  })

  it("never counts a tree round, branches, textile or an unmapped type as a bin", () => {
    assert.strictEqual(profile([d("TREE", "2027-01-09")], 2027).outcome, "treeOnly")
    assert.strictEqual(profile([d("GREY", "2026-10-05"), d("TREE", "2027-01-09"), d("BRANCHES", "2027-03-01")], 2027).outcome, "none")
    assert.strictEqual(profile([{ key: "Unknown", unverified: true, dates: ["2026-10-05", "2027-03-01"] }], 2027).outcome, "noSchedule")
    assert.strictEqual(profile([], 2027).outcome, "noSchedule")
  })

  it("never counts textile as a bin", () => {
    assert.strictEqual(profile([d("GREY", "2026-10-05"), d("TEXTILE", "2027-03-01")], 2027).outcome, "none")
    assert.strictEqual(profile([d("TEXTILE", "2026-10-05", "2027-03-01")], 2027).outcome, "noSchedule")
  })
})

const complete = profile([d("GREY", "2026-10-05", "2027-02-01")], 2027)
const fresh = profile([d("GREY", "2027-02-03")], 2027)
const empty = profile([], 2027)
const lose = profile([d("GREY", "2026-10-05", "2027-03-01"), d("PAPER", "2026-11-02")], 2027)
const none = profile([d("PAPER", "2026-11-02"), d("PACKAGES", "2026-12-01")], 2027)
const tree = profile([d("TREE", "2027-01-09")], 2027)
const times = (n: number, home: Home): ReadonlyArray<Home> => Arr.replicate(home, n)

describe("type survey verdict", () => {
  it("needs the 30 homes of an admission sample, and draws at most 90", () => {
    assert.strictEqual(MIN_BASELINE, 30)
    assert.strictEqual(MAX_DRAWS, 90)
  })

  it(`is complete only with ${MIN_BASELINE} homes with a baseline, none lost, none new or without a schedule`, () => {
    assert.strictEqual(verdict(tally([...times(MIN_BASELINE, complete), { miss: "unitMissing" }, { miss: "notFound164" }])), "complete")
  })

  it("cannot judge one complete home among new ones", () => {
    assert.strictEqual(verdict(tally([complete, ...times(29, fresh)])), "cannotJudge")
    assert.strictEqual(verdict(tally([...times(MIN_BASELINE, complete), fresh])), "cannotJudge")
  })

  it("cannot judge a home without a schedule: a dropped 2026 calendar looks the same", () => {
    assert.strictEqual(verdict(tally([...times(MIN_BASELINE, complete), empty])), "cannotJudge")
  })

  it(`cannot judge fewer than ${MIN_BASELINE} homes with a baseline`, () => {
    assert.strictEqual(verdict(tally([...times(MIN_BASELINE - 1, complete), { miss: "notFound" }])), "cannotJudge")
  })

  it("finds gaps in a home that lost a type, has no days, or only a tree round", () => {
    for (const gap of [lose, none, tree]) assert.strictEqual(verdict(tally([...times(MIN_BASELINE, complete), gap])), "gaps")
    const t = tally([complete, lose, none])
    assert.deepStrictEqual(t.lostTypes, { PAPER: 1 })
    assert.deepStrictEqual(t.noneHad, { PAPER: 1, PACKAGES: 1 })
  })

  it("has no baseline when no home had days the year before (a collector's first year, or dropped days)", () => {
    const t = tally([...times(3, fresh), empty, { miss: "notFound164" }])
    assert.strictEqual(verdict(t), "noBaseline")
    assert.deepStrictEqual(t.outcomes, { new: 3, noSchedule: 1, notFound164: 1 })
  })
})

describe("type survey stops", () => {
  it(`stops after ${MAX_REFUSALS_IN_A_ROW} code-164 answers in a row, and a found or unknown address resets the count`, () => {
    const run = (lookups: ReadonlyArray<Lookup>) =>
      Arr.reduce(lookups, { inRow: 0, steps: [] as Array<string> }, (acc, l) => {
        const next = afterLookup(acc.inRow, l)
        return { inRow: next.inRow, steps: [...acc.steps, "stop" in next.step ? `stop:${next.step.stop}` : "miss" in next.step ? next.step.miss : "go"] }
      })
    const refusals = Arr.replicate("refused164" as Lookup, MAX_REFUSALS_IN_A_ROW)
    assert.deepStrictEqual(run(refusals).steps.at(-1), `stop:${MAX_REFUSALS_IN_A_ROW} code-164 answers in a row`)
    assert.deepStrictEqual(run(refusals).steps.slice(0, -1), Arr.replicate("notFound164", MAX_REFUSALS_IN_A_ROW - 1))
    for (const reset of ["found", "notFound"] as const) {
      const steps = run([...refusals.slice(1), reset, ...refusals.slice(1)]).steps
      assert.isFalse(steps.some((x) => x.startsWith("stop")), reset)
    }
  })

  it("stops at once on any other failure, naming only its tag", () => {
    assert.deepStrictEqual(afterLookup(0, "failed:TransportError").step, { stop: "fetchAddress: TransportError" })
    assert.deepStrictEqual(afterLookup(3, "failed:UpstreamRejected").step, { stop: "fetchAddress: UpstreamRejected" })
  })

  /** Homes from a list, one per draw; the last repeats. */
  const from = (list: ReadonlyArray<Home>) =>
    Effect.map(Ref.make(0), (i) => Effect.map(Ref.getAndUpdate(i, (n) => n + 1), (n) => list[Math.min(n, list.length - 1)] ?? empty))
  const run = (wanted: number, maxDraws: number, one: Effect.Effect<Home, Stopped>, budget: Duration.Input = "1 hour") =>
    collect({ wanted, maxDraws, one, home: (h) => h, budget })

  it.effect(`draws until ${MIN_BASELINE} homes have a baseline, past homes without one`, () =>
    Effect.gen(function*() {
      const one = yield* from([...times(10, fresh), { miss: "unitMissing" }, ...times(MIN_BASELINE, complete), complete])
      const r = yield* run(MIN_BASELINE, MAX_DRAWS, one)
      assert.strictEqual(r.homes.length, 11 + MIN_BASELINE)
      assert.deepStrictEqual(r.stopped, Option.none())
      // The new homes still keep it from `complete`.
      assert.strictEqual(verdict(tally(r.homes)), "cannotJudge")
    }))

  it.effect("stops early on the baseline count alone, never on what the homes show", () =>
    Effect.gen(function*() {
      const one = yield* from([lose, ...times(MIN_BASELINE, complete)])
      const r = yield* run(MIN_BASELINE, MAX_DRAWS, one)
      assert.strictEqual(r.homes.length, MIN_BASELINE)
      assert.strictEqual(verdict(tally(r.homes)), "gaps")
    }))

  it.effect(`stops at ${MAX_DRAWS} draws, short of a baseline: cannot judge`, () =>
    Effect.gen(function*() {
      const one = yield* from([complete, fresh])
      const r = yield* run(MIN_BASELINE, MAX_DRAWS, one)
      assert.strictEqual(r.homes.length, MAX_DRAWS)
      assert.strictEqual(verdict(tally(r.homes)), "cannotJudge")
    }))

  it.effect("keeps the homes so far when the survey stops, and calls the run incomplete", () =>
    Effect.gen(function*() {
      const n = yield* Ref.make(0)
      const one = Effect.flatMap(Ref.updateAndGet(n, (i) => i + 1), (i) =>
        i === 3 ? Effect.fail(new Stopped({ reason: "fetchAddress: TransportError" })) : Effect.succeed(complete))
      const r = yield* run(MIN_BASELINE, MAX_DRAWS, one)
      assert.strictEqual(r.homes.length, 2)
      assert.deepStrictEqual(r.stopped, Option.some("fetchAddress: TransportError"))
      assert.strictEqual(runVerdict(tally(r.homes), r.stopped), "incomplete")
    }))

  it.effect("keeps the homes so far when the survey runs out of time", () =>
    Effect.gen(function*() {
      const one = Effect.andThen(Effect.sleep("1 second"), Effect.succeed(complete))
      const fiber = yield* Effect.forkChild(run(MIN_BASELINE, MAX_DRAWS, one, "3500 millis"))
      yield* TestClock.adjust("10 seconds")
      const r = yield* Fiber.join(fiber)
      assert.strictEqual(r.homes.length, 3)
      assert.deepStrictEqual(r.stopped, Option.some("timed out"))
      assert.strictEqual(runVerdict(tally(r.homes), r.stopped), "incomplete")
    }))

  it.effect("reports the verdict itself when the run finished", () =>
    Effect.gen(function*() {
      const r = yield* run(MIN_BASELINE, MAX_DRAWS, Effect.succeed(complete))
      assert.deepStrictEqual(r.stopped, Option.none())
      assert.strictEqual(runVerdict(tally(r.homes), r.stopped), "complete")
    }))
})
