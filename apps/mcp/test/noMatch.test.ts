/**
 * The `-t` guard (`scripts/vitest/no-match.ts`): a run whose pattern matched no test fails, because
 * vitest exits 0 when every test is skipped and a seeded live rerun would pass having asked nothing.
 */
import { assert, describe, it } from "@effect/vitest"
import { testsRun, verdict } from "../../../scripts/vitest/no-match.ts"

describe("vitest -t guard", () => {
  it("fails a -t run in which no test ran, naming the pattern, both causes and the ' > ' joiner", () => {
    const message = verdict(/every served municipality zrd/, 0)
    assert.isDefined(message)
    assert.include(message ?? "", "/every served municipality zrd/")
    assert.include(message ?? "", "matched none, or every match was skipped (live tests need KLIKO_LIVE=1)")
    assert.include(message ?? "", "\" > \"")
  })

  it("counts the tests that passed or failed in every module, and nothing else", () => {
    const module = (passed: number, failed: number) => ({
      children: { allTests: (state: "passed" | "failed") => Array.from({ length: state === "passed" ? passed : failed }, () => state) }
    })
    assert.strictEqual(testsRun([module(2, 1), module(0, 3)]), 6)
    assert.strictEqual(testsRun([module(0, 0)]), 0)
    assert.strictEqual(testsRun([]), 0)
  })

  it("leaves a run alone when a test ran, or when no pattern was given", () => {
    assert.isUndefined(verdict(/zrd/, 1))
    assert.isUndefined(verdict(undefined, 0))
  })
})
