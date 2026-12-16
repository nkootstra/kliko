/**
 * The pause holds in production: the local admission override (`KLIKO_LIVE_ADMIT`) is read by the live test
 * alone, never by the SDK, and the nightly workflow never sets it.
 */
import { assert, describe, it } from "@effect/vitest"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { type Env, liveRuns } from "./pause.ts"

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
    assert.include(readFileSync(join(root, "packages/burgerportaal/test/pause.ts"), "utf8"), "env[\"KLIKO_LIVE_ADMIT\"]")
  })
})

describe("liveRuns: when the live block runs", () => {
  it.each([
    ["not live, not paused", {}, false, false],
    ["live, not paused", { KLIKO_LIVE: "1" }, false, true],
    ["live, paused, admission unset", { KLIKO_LIVE: "1" }, true, false],
    ["live, paused, admission empty", { KLIKO_LIVE: "1", KLIKO_LIVE_ADMIT: "" }, true, false],
    ["live, paused, admission \"0\"", { KLIKO_LIVE: "1", KLIKO_LIVE_ADMIT: "0" }, true, false],
    ["live, paused, admission \"true\"", { KLIKO_LIVE: "1", KLIKO_LIVE_ADMIT: "true" }, true, false],
    ["live \"true\", paused, admitted", { KLIKO_LIVE: "true", KLIKO_LIVE_ADMIT: "1" }, true, false],
    ["admitted without live", { KLIKO_LIVE_ADMIT: "1" }, true, false],
    ["admitted without live, not paused", { KLIKO_LIVE_ADMIT: "1" }, false, false],
    ["live and admitted, paused", { KLIKO_LIVE: "1", KLIKO_LIVE_ADMIT: "1" }, true, true]
  ] satisfies ReadonlyArray<readonly [string, Env, boolean, boolean]>)("%s", (_, env, paused, runs) => {
    assert.strictEqual(liveRuns(env, paused), runs)
  })

  /**
   * The nightly's live step: its `env:` block, plus anything its `run:` exports. A small reader for this one
   * step's shape (`KEY: value` lines, `export KEY=value`), so a new variable there is seen without a YAML library.
   */
  const nightlyEnv = (): Env => {
    const lines = readFileSync(join(root, ".github/workflows/live.yml"), "utf8").split("\n")
    const step = lines.findIndex((line) => line.trim() === "- name: Run the live tests (output discarded)")
    assert.isAbove(step, -1, "the live step is found")
    const end = lines.findIndex((line, i) => i > step && /^\s*- (name|uses|run):/.test(line))
    const body = lines.slice(step + 1, end === -1 ? undefined : end)
    const env: Record<string, string> = {}
    for (const line of body) {
      const pair = /^\s{10}([A-Z_][A-Z0-9_]*):\s*(.*)$/.exec(line)
      if (pair?.[1] !== undefined && pair[2] !== undefined) env[pair[1]] = pair[2].replace(/^"(.*)"$/, "$1")
      for (const exported of line.matchAll(/export ([A-Z_][A-Z0-9_]*)=(\S+)/g)) {
        if (exported[1] !== undefined && exported[2] !== undefined) env[exported[1]] = exported[2].replace(/[;"]/g, "")
      }
    }
    return env
  }

  it("is false for the nightly's live step while paused, though it has KLIKO_LIVE and the key", () => {
    const env = nightlyEnv()
    assert.strictEqual(env["KLIKO_LIVE"], "1", "the reader sees the live step's KLIKO_LIVE")
    assert.property(env, "BURGERPORTAAL_API_KEY", "the reader sees the key")
    assert.strictEqual(liveRuns(env, true), false)
  })

  it("decides live.test's live block, and nothing else does", () => {
    const source = readFileSync(join(root, "packages/burgerportaal/test/live.test.ts"), "utf8")
    assert.include(source, "describe.runIf(liveRuns(process.env, PAUSED))(\"live\"")
    assert.match(source, /^const PAUSED = Registry\.paused !== null$/m)
    assert.notInclude(source, "process.env[\"KLIKO_LIVE\"]")
    assert.notInclude(source, "process.env[\"KLIKO_LIVE_ADMIT\"]")
    assert.notMatch(source, /describe\.(skipIf|runIf)\((?!liveRuns\(|PAUSED && !admitted\()/)
  })
})

