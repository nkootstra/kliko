import { assert, describe, it } from "@effect/vitest"
import * as Arr from "effect/Array"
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
  MAX_REFUSALS_IN_A_ROW,
  MIN_BASELINE,
  profile,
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

  it.effect("keeps the homes so far when the survey stops", () =>
    Effect.gen(function*() {
      const n = yield* Ref.make(0)
      const one = Effect.flatMap(Ref.updateAndGet(n, (i) => i + 1), (i) =>
        i === 3 ? Effect.fail(new Stopped({ reason: "fetchAddress: TransportError" })) : Effect.succeed(i))
      const run = yield* collect(10, one, "1 hour")
      assert.deepStrictEqual(run.homes, [1, 2])
      assert.deepStrictEqual(run.stopped, Option.some("fetchAddress: TransportError"))
    }))

  it.effect("keeps the homes so far when the survey runs out of time", () =>
    Effect.gen(function*() {
      const n = yield* Ref.make(0)
      const one = Effect.andThen(Effect.sleep("1 second"), Ref.updateAndGet(n, (i) => i + 1))
      const fiber = yield* Effect.forkChild(collect(10, one, "3500 millis"))
      yield* TestClock.adjust("10 seconds")
      const run = yield* Fiber.join(fiber)
      assert.deepStrictEqual(run.homes, [1, 2, 3])
      assert.deepStrictEqual(run.stopped, Option.some("timed out"))
    }))

  it.effect("finishes without a reason when every home is asked", () =>
    Effect.gen(function*() {
      const run = yield* collect(3, Effect.succeed(1), "1 hour")
      assert.deepStrictEqual(run, { homes: [1, 1, 1], stopped: Option.none() })
    }))
})
