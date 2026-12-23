/**
 * The nightly live check (`.github/workflows/live.yml`): the step that runs BurgerPortaal's live test must pass it
 * the `BURGERPORTAAL_API_KEY` secret, or
 * every collector of that platform is withdrawn and the test proves nothing; and the step that runs Montferland's the
 * `MONTFERLAND_API_KEY` secret, or its second oracle (the Montferland app's next few collections) cannot be asked.
 */
import { assert, describe, it } from "@effect/vitest"
import { existsSync, readdirSync, readFileSync } from "node:fs"

const workflow = readFileSync(new URL("../../../.github/workflows/live.yml", import.meta.url), "utf8")
/** The workflow's steps, each from its `- ` line to the next. */
const steps = workflow.split(/\n(?=      - )/)

describe("live.yml", () => {
  it("runs only live.test.ts and includes each provider with a live suite once", () => {
    const packages = new URL("../../../packages/", import.meta.url)
    const providers = readdirSync(packages).filter((pkg) => existsSync(new URL(`${pkg}/test/live.test.ts`, packages)))
    const [, minutes, listed = ""] = /bun scripts\/live-run\.ts "\$RUNNER_TEMP\/live-results\.json" (\d+) \\\n +([a-z0-9 ]+) \\\n/.exec(workflow) ?? []
    assert.sameMembers(listed.split(" "), providers)
    // The packages stop early enough for the job to report what did finish.
    const job = Number(/timeout-minutes: (\d+)/.exec(workflow)?.[1])
    assert.isAtMost(Number(minutes), job - 10)
  })

  it("passes BURGERPORTAAL_API_KEY to the step that runs the burgerportaal package", () => {
    const runs = steps.filter((step) => /live-run\.ts[^&]*\bburgerportaal\b/.test(step))
    assert.lengthOf(runs, 1, "one step runs BurgerPortaal's live test")
    assert.match(runs[0] ?? "", /\n {8}env:\n(?: {10}.*\n)*? {10}BURGERPORTAAL_API_KEY: \$\{\{ secrets\.BURGERPORTAAL_API_KEY \}\}\n/)
  })

  it("passes MONTFERLAND_API_KEY to the step that runs the montferland package", () => {
    const runs = steps.filter((step) => /live-run\.ts[^&]*\bmontferland\b/.test(step))
    assert.lengthOf(runs, 1, "one step runs Montferland's live test")
    assert.match(runs[0] ?? "", /\n {8}env:\n(?: {10}.*\n)*? {10}MONTFERLAND_API_KEY: \$\{\{ secrets\.MONTFERLAND_API_KEY \}\}\n/)
  })
})
