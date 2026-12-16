/**
 * The pause holds in production: the local admission override (`KLIKO_LIVE_ADMIT`) is read by the live test
 * alone, never by the SDK, and the nightly workflow never sets it.
 */
import { assert, describe, it } from "@effect/vitest"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { liveRuns } from "./pause.ts"

const root = fileURLToPath(new URL("../../../", import.meta.url))
const files = (dir: string): ReadonlyArray<string> =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? files(path) : [path]
  })

describe("the local admission override", () => {
  it("is never set by the nightly workflow", () => {
    const workflows = readdirSync(join(root, ".github/workflows")).map((name) => readFileSync(join(root, ".github/workflows", name), "utf8"))
    assert.isAbove(workflows.length, 0)
    for (const workflow of workflows) assert.notInclude(workflow, "KLIKO_LIVE_ADMIT")
    assert.include(readFileSync(join(root, ".github/workflows/live.yml"), "utf8"), "--project burgerportaal", "the project stays in the nightly run")
  })

  it("is never read by the SDK: only the live test can lift the pause's skip, never `collectors`", () => {
    const sources = files(join(root, "packages/burgerportaal/src"))
    assert.isAbove(sources.length, 0)
    for (const source of sources) assert.notInclude(readFileSync(source, "utf8"), "KLIKO_LIVE_ADMIT", source)
    assert.include(readFileSync(join(root, "packages/burgerportaal/test/pause.ts"), "utf8"), "env[\"KLIKO_LIVE_ADMIT\"] === \"1\"")
  })
})

/** The `env:` block of live.yml's step that runs the live tests: the only environment the nightly sets. */
const liveStepEnv = (): Record<string, string> => {
  const lines = readFileSync(join(root, ".github/workflows/live.yml"), "utf8").split("\n")
  const step = lines.findIndex((line) => /^\s*- name: Run the live tests/.test(line))
  assert.isAtLeast(step, 0, "live.yml has its live-test step")
  const env = lines.findIndex((line, i) => i > step && /^\s*env:\s*$/.test(line))
  const indent = (line: string) => line.length - line.trimStart().length
  const body = lines.slice(env + 1)
  const end = body.findIndex((line) => line.trim() !== "" && indent(line) <= indent(lines[env] ?? ""))
  return Object.fromEntries(
    body.slice(0, end).flatMap((line) => {
      const pair = /^\s*([A-Z_]+):\s*(.*)$/.exec(line)
      return pair === null ? [] : [[pair[1] ?? "", (pair[2] ?? "").replace(/^"(.*)"$/, "$1")]]
    })
  )
}

describe("when the live block runs", () => {
  const cases: ReadonlyArray<readonly [Record<string, string>, boolean, boolean]> = [
    [{}, false, false],
    [{}, true, false],
    [{ KLIKO_LIVE: "1" }, false, true],
    [{ KLIKO_LIVE: "1" }, true, false],
    [{ KLIKO_LIVE: "1", KLIKO_LIVE_ADMIT: "" }, true, false],
    [{ KLIKO_LIVE: "1", KLIKO_LIVE_ADMIT: "0" }, true, false],
    [{ KLIKO_LIVE: "1", KLIKO_LIVE_ADMIT: "true" }, true, false],
    [{ KLIKO_LIVE: "1", KLIKO_LIVE_ADMIT: "1" }, true, true],
    [{ KLIKO_LIVE_ADMIT: "1" }, true, false],
    [{ KLIKO_LIVE_ADMIT: "1" }, false, false],
    [{ KLIKO_LIVE: "true", KLIKO_LIVE_ADMIT: "1" }, true, false],
    [{ KLIKO_LIVE: "0" }, false, false]
  ]
  for (const [env, paused, runs] of cases) {
    it(`${runs ? "runs" : "skips"} for ${JSON.stringify(env)}${paused ? " while paused" : ""}`, () => {
      assert.strictEqual(liveRuns(env, paused), runs)
    })
  }

  it("never runs while paused on the nightly's own environment, though it sets KLIKO_LIVE=1", () => {
    const env = liveStepEnv()
    assert.strictEqual(env["KLIKO_LIVE"], "1", "the step is found and read")
    assert.property(env, "BURGERPORTAAL_API_KEY", "the step is found and read")
    assert.isFalse(liveRuns(env, true))
  })

  it("is what live.test.ts skips on", () => {
    const source = readFileSync(join(root, "packages/burgerportaal/test/live.test.ts"), "utf8")
    assert.include(source, "const PAUSED = Registry.paused !== null")
    assert.include(source, "const RUNS = liveRuns(process.env, PAUSED)")
    assert.include(source, "describe.skipIf(!RUNS)(\"live\"")
    assert.strictEqual(source.match(/describe\.(skipIf|runIf)\(/g)?.length, 2, "no other gate around the live block")
  })
})
