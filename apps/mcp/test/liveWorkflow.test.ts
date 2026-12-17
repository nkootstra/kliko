/**
 * The nightly live check (`.github/workflows/live.yml`): the step that runs BurgerPortaal's live test must pass it
 * the `BURGERPORTAAL_API_KEY` secret, or every BurgerPortaal collector is withdrawn and the test proves nothing.
 */
import { assert, describe, it } from "@effect/vitest"
import { readFileSync } from "node:fs"

const workflow = readFileSync(new URL("../../../.github/workflows/live.yml", import.meta.url), "utf8")
/** The workflow's steps, each from its `- ` line to the next. */
const steps = workflow.split(/\n(?=      - )/)

describe("live.yml", () => {
  it("passes BURGERPORTAAL_API_KEY to the step that runs the burgerportaal project", () => {
    const runs = steps.filter((step) => /--project burgerportaal\b/.test(step))
    assert.lengthOf(runs, 1, "one step runs BurgerPortaal's live test")
    assert.match(runs[0] ?? "", /\n {8}env:\n(?: {10}.*\n)*? {10}BURGERPORTAAL_API_KEY: \$\{\{ secrets\.BURGERPORTAAL_API_KEY \}\}\n/)
  })
})
