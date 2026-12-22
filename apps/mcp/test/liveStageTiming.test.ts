import { assert, describe, it } from "@effect/vitest"
import { failuresChanged, summarise } from "../../../scripts/live-summary.ts"

const results = {
  testResults: [{ name: "/x/packages/burgerportaal/test/live.test.ts", assertionResults: [{ fullName: "live: Testdorp", status: "failed" }] }]
}
const timing = {
  draw: { calls: 1, ms: 12 },
  resolve: { calls: 3, ms: 400 },
  pickups: { calls: 2, ms: 99 },
  portal: { calls: 2, ms: 5_000 }
}
const sample = { entry: "burgerportaal", code: "9999", tried: 2, timing }

describe("BurgerPortaal timing in the public live summary", () => {
  it("sums completed samples and strata without changing the verdict or issue notifications", () => {
    const { markdown, passed } = summarise(results, [sample, { ...sample, stratum: "units" }])
    assert.include(markdown, "| draw | 2 | 24 |")
    assert.include(markdown, "| resolve | 6 | 800 |")
    assert.include(markdown, "| pickups | 4 | 198 |")
    assert.include(markdown, "| portal | 4 | 10000 |")
    assert.isFalse(passed)
    assert.isFalse(failuresChanged(summarise(results, [sample]).markdown, markdown))
  })

  it("prints only known numeric totals and omits the section when no complete timing is available", () => {
    const ignored = [
      { ...sample, timing: undefined },
      { ...sample, entry: "other" },
      { ...sample, timing: { ...timing, portal: { calls: -1, ms: "private" } } },
      { ...sample, timing: { ...timing, draw: { calls: 1, ms: -5 } } }
    ]
    assert.notInclude(summarise(results, ignored).markdown, "## BurgerPortaal sample timing")
    const { markdown } = summarise(results, [...ignored, { ...sample, timing: { ...timing, private: "private" } }])
    assert.include(markdown, "## BurgerPortaal sample timing")
    assert.include(markdown, "| draw | 1 | 12 |")
    assert.notInclude(markdown, "private")
  })
})
