/**
 * The pause holds in production: the local admission override (`KLIKO_LIVE_ADMIT`) is read by the live test
 * alone, never by the SDK, and the nightly workflow never sets it.
 */
import { assert, describe, it } from "@effect/vitest"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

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
    assert.include(readFileSync(join(root, "packages/burgerportaal/test/live.test.ts"), "utf8"), "process.env[\"KLIKO_LIVE_ADMIT\"]")
  })
})
