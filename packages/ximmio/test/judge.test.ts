/**
 * The live test's next-year judgement (`judge.ts`), offline: the owner's recheck of 18 December 2026
 * must recheck a nightly sample with no home that has next year's pickups, and must never pass a
 * municipality where the recheck finds none either.
 */
import { assert, describe, it } from "@effect/vitest"
import { LiveSample } from "@kliko/pdok/testing"
import * as Effect from "effect/Effect"
import * as Ref from "effect/Ref"
import { readFileSync } from "node:fs"
import { judge, judgeWithRecheck } from "./judge.ts"

type Tally = {
  readonly nextYear: number
  readonly thisYearOnly: number
  readonly noSchedule: number
  readonly failed: ReadonlyArray<string>
}

const tally = (nextYear: number, thisYearOnly: number, noSchedule: number): Tally => ({ nextYear, thisYearOnly, noSchedule, failed: [] })

/** Runs the judgement with a fake draw that answers `rounds` in turn (the last one again after that), counting draws. */
const run = (first: Tally, rounds: ReadonlyArray<Tally>, asked = 6) =>
  Effect.gen(function*() {
    const draws = yield* Ref.make(0)
    const checked = yield* Ref.make(0)
    const judgement = yield* judgeWithRecheck({
      asked,
      first,
      draw: (n) =>
        Ref.getAndUpdate(draws, (d) => d + 1).pipe(
          Effect.map((d) => {
            assert.strictEqual(n, LiveSample.RECHECK_HOMES)
            return rounds[Math.min(d, rounds.length - 1)] ?? tally(0, 0, n)
          })
        ),
      checkRecheck: () => Ref.update(checked, (c) => c + 1).pipe(Effect.runSync)
    })
    return { judgement, draws: yield* Ref.get(draws), checked: yield* Ref.get(checked) }
  })

describe("judge", () => {
  it("passes a sample with a home that has next year's pickups", () => {
    assert.strictEqual(judge({ asked: 6, nextYear: 1, thisYearOnly: 0 }, "first"), "pass")
  })

  it("fails a home with this year only at once, never rechecked", () => {
    assert.strictEqual(judge({ asked: 6, nextYear: 5, thisYearOnly: 1 }, "first"), "fail")
    assert.strictEqual(judge({ asked: 6, nextYear: 0, thisYearOnly: 1 }, "first"), "fail")
  })

  it("rechecks a nightly sample with no home that has next year's pickups", () => {
    assert.strictEqual(judge({ asked: 6, nextYear: 0, thisYearOnly: 0 }, "first"), "recheck")
  })

  it("never rechecks a proof run or a recheck", () => {
    assert.strictEqual(judge({ asked: 30, nextYear: 0, thisYearOnly: 0 }, "first"), "noHomes")
    assert.strictEqual(judge({ asked: LiveSample.RECHECK_DRAWS, nextYear: 0, thisYearOnly: 0 }, "recheck"), "noHomes")
  })
})

describe("judgeWithRecheck", () => {
  it.effect("passes Haarlemmermeer's night (5 without a schedule) once the recheck finds homes with bins", () =>
    Effect.gen(function*() {
      const result = yield* run(tally(0, 0, 5), [tally(14, 0, 16), tally(16, 0, 14)])
      assert.strictEqual(result.judgement, "pass")
      assert.isAbove(result.draws, 0)
      assert.strictEqual(result.checked, 1)
    }))

  it.effect("fails a municipality where none of the rechecked homes has next year's pickups", () =>
    Effect.gen(function*() {
      const result = yield* run(tally(0, 0, 5), [tally(0, 0, 30)])
      assert.strictEqual(result.judgement, "noHomes")
      assert.strictEqual(result.draws, LiveSample.RECHECK_ROUNDS)
    }))

  it.effect("fails a recheck with a home that has this year only", () =>
    Effect.gen(function*() {
      const result = yield* run(tally(0, 0, 6), [tally(29, 1, 0)])
      assert.strictEqual(result.judgement, "fail")
    }))

  it.effect("asks nothing more when the first sample can be judged", () =>
    Effect.gen(function*() {
      const passed = yield* run(tally(3, 0, 3), [tally(30, 0, 0)])
      assert.deepStrictEqual([passed.judgement, passed.draws, passed.checked], ["pass", 0, 0])
      const failed = yield* run(tally(0, 1, 5), [tally(30, 0, 0)])
      assert.deepStrictEqual([failed.judgement, failed.draws], ["fail", 0])
      const proof = yield* run(tally(0, 0, 30), [tally(30, 0, 0)], 30)
      assert.deepStrictEqual([proof.judgement, proof.draws], ["noHomes", 0])
    }))
})

describe("the live test's wiring", () => {
  // The live test can't run offline, so this pins, in its source, that every served municipality's next-year
  // check goes through judgeWithRecheck and no longer asserts next year's pickups on the first sample alone.
  const source = readFileSync(new URL("./live.test.ts", import.meta.url), "utf8")
  const start = source.indexOf('"live: every served municipality"')
  const served = source.slice(start, source.indexOf("describe.skipIf", start + 1))

  it("judges every served municipality with judgeWithRecheck, drawing from the same municipality", () => {
    assert.isAbove(start, -1, "the test is found")
    assert.include(served, "judgeWithRecheck({")
    assert.include(served, "draw: (n) => sample(tenant, municipality.code, n)")
    assert.include(served, "strict(recheck)")
    assert.include(served, 'assert.strictEqual(judgement, "pass"')
  })

  it("applies the strict rules to the first sample before judging next year's pickups", () => {
    assert.include(served, "strict(tally)")
    assert.isBelow(served.indexOf("strict(tally)"), served.indexOf("judgeWithRecheck({"), "strict(tally) comes first")
  })

  it("judges the first sample by the addresses actually asked for", () => {
    assert.include(served, "asked: samples,")
  })

  it("no longer fails on the first sample's next year alone", () => {
    assert.notInclude(served, "tally.nextYear")
    assert.notInclude(served, "tally.thisYearOnly")
  })
})
