/**
 * The `-t` guard (`scripts/vitest/no-match.ts`): a run whose pattern matched no test fails, because
 * vitest exits 0 when every test is skipped and a seeded live rerun would pass having asked nothing.
 */
import { assert, describe, it } from "@effect/vitest"
import { verdict } from "../../../scripts/vitest/no-match.ts"

describe("vitest -t guard", () => {
  it("fails a run whose -t pattern matched no test, naming the pattern and the ' > ' joiner", () => {
    const message = verdict(/every served municipality zrd/, 0)
    assert.isDefined(message)
    assert.include(message ?? "", "/every served municipality zrd/")
    assert.include(message ?? "", "\" > \"")
  })

  it("leaves a run alone when a test ran, or when no pattern was given", () => {
    assert.isUndefined(verdict(/zrd/, 1))
    assert.isUndefined(verdict(undefined, 0))
  })
})
