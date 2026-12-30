/**
 * Turbo replays a cached test task when its inputs are unchanged, so a file a test reads that is not among them can
 * change without the test running again: a stale pass. Every file the tests read outside their own package must be
 * matched by the task's inputs (`turbo.json`, and a package's own `turbo.json` that extends it).
 */
import { assert, describe, it } from "@effect/vitest"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import * as Schema from "effect/Schema"

const root = join(import.meta.dirname, "../../..")

const Task = Schema.Struct({ inputs: Schema.optional(Schema.Array(Schema.String)), dependsOn: Schema.optional(Schema.Array(Schema.String)) })
const Turbo = Schema.Struct({
  globalDependencies: Schema.optional(Schema.Array(Schema.String)),
  extends: Schema.optional(Schema.Array(Schema.String)),
  tasks: Schema.Record(Schema.String, Task)
})
const read = (path: string) => Schema.decodeUnknownSync(Schema.fromJsonString(Turbo))(readFileSync(join(root, path), "utf8"))

/**
 * The test task's inputs for the package at `dir`, as repository paths: the root's, extended or replaced by the
 * package's; and, through `^build`, the build inputs of each workspace package it depends on.
 */
const testInputs = (dir: string): ReadonlyArray<string> => {
  const base = read("turbo.json")
  const inherited = base.tasks["test"]?.inputs ?? []
  const own = existsSync(join(root, dir, "turbo.json")) ? read(join(dir, "turbo.json")).tasks["test"]?.inputs : undefined
  const inputs = own === undefined ? inherited : own[0] === "$TURBO_EXTENDS$" ? [...inherited, ...own.slice(1)] : own
  const { dependencies = {} } = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({ dependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)) })))(
    readFileSync(join(root, dir, "package.json"), "utf8")
  )
  const built = base.tasks["test"]?.dependsOn?.includes("^build") === true
    ? Object.keys(dependencies).filter((name) => name.startsWith("@kliko/")).flatMap((name) =>
      (base.tasks["build"]?.inputs ?? []).map((glob) => `packages/${name.slice("@kliko/".length)}/${glob}`)
    )
    : []
  return [
    ...(base.globalDependencies ?? []),
    ...inputs.map((glob) => (glob.startsWith("$TURBO_ROOT$/") ? glob.slice("$TURBO_ROOT$/".length) : `${dir}/${glob}`)),
    ...built
  ]
}

/** Turbo's globs as the inputs use them: `**` any depth, `*` within one path segment. */
const matchesGlob = (file: string, glob: string) =>
  new RegExp(`^${glob.split("**").map((part) => part.split("*").map((text) => text.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*")).join(".*")}$`).test(file)

const covered = (inputs: ReadonlyArray<string>, file: string) => inputs.some((glob) => !glob.startsWith("!") && matchesGlob(file, glob))

/** Every repository file named by a static `../../../<path>` in mcp's tests, and those the tests read by a computed path. */
const readByMcp = (): ReadonlyArray<string> => {
  const tests = join(root, "apps/mcp/test")
  const named = readdirSync(tests).filter((name) => name.endsWith(".ts")).flatMap((name) =>
    Array.from(readFileSync(join(tests, name), "utf8").matchAll(/["'`]\.\.\/\.\.\/\.\.\/([\w.-]+(?:\/[\w.-]+)*\.\w+)["'`]/g), (m) => m[1] ?? "")
  )
  const computed = [
    // coverage.test.ts and inventory.test.ts: the texts that state the counts.
    "README.md",
    "INSTALL.md",
    "docs/INVENTORY.md",
    // liveWorkflow.test.ts, liveTitles.test.ts, liveFirstSample.test.ts, liveOffline.test.ts: every package's live test.
    "packages/opzet/test/live.test.ts",
    // deployWorkflow.test.ts: each workflow that deploys.
    ".github/workflows/ci.yml",
    ".github/workflows/preview-cleanup.yml",
    // liveCounts.test.ts: the scripts it runs.
    "scripts/live-run.ts",
    "scripts/live-summary.ts",
    // rules.test.ts: the lint config, the plugin and its fixtures.
    ".oxlintrc.json",
    "scripts/oxlint/kliko.ts",
    "scripts/oxlint/fixtures/Bad.ts"
    // maintenanceSnapshot.test.ts checks only that each package's README.md and VERIFICATION.md exist. Their text
    // never changes a result, so they are not inputs: an edit to them does not run these tests again.
  ]
  // A listed file that is gone is a stale list, never a file to skip.
  assert.deepStrictEqual(computed.filter((file) => !existsSync(join(root, file))), [], "the computed list names files that exist")
  return [...new Set([...named, ...computed])].filter((file) => existsSync(join(root, file))).sort()
}

describe("turbo's test inputs", () => {
  it("cover every file mcp's tests read outside apps/mcp", () => {
    const files = readByMcp()
    assert.isAbove(files.length, 20, "the scan found the files the tests name")
    const inputs = testInputs("apps/mcp")
    assert.deepStrictEqual(files.filter((file) => !covered(inputs, file)), [])
  })

  it("cover another package's test fixtures, which a package's tests import", () => {
    // Opzet's tests import @kliko/pdok/testing (vitest.config.ts), and depend on pdok only through its build, whose
    // inputs are pdok's src.
    assert.isTrue(covered(testInputs("packages/opzet"), "packages/pdok/testing/index.ts"))
  })
})
