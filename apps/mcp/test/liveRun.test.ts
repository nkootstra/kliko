/**
 * The nightly run's packages (`scripts/live-run.ts`), each in a process of its
 * own: one that stalls or crashes costs its own results, never the others'.
 */
import { assert, describe, it } from "@effect/vitest"
import { spawn } from "node:child_process"
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { fileURLToPath } from "node:url"
import * as Schema from "effect/Schema"
import { merge, pooled, runUntil } from "../../../scripts/live-run.ts"
import { failuresChanged, maintenanceSnapshot, NONE_RAN, summarise } from "../../../scripts/live-summary.ts"

const of = (name: string, status: "passed" | "failed") => ({
  package: name,
  results: {
    success: status === "passed",
    numFailedTests: status === "failed" ? 1 : 0,
    numFailedTestSuites: status === "failed" ? 1 : 0,
    testResults: [{ name: `/x/packages/${name}/test/live.test.ts`, status, assertionResults: [{ fullName: "live: Testdorp", status }] }]
  }
})
const stalled = { package: "burgerportaal", results: undefined }

describe("live-run: merge", () => {
  it("passes when every package finished and passed", () =>
    assert.isTrue(summarise(merge([of("opzet", "passed"), of("rova", "passed")]), []).passed))

  it("keeps the other packages' results when one did not finish, and fails naming it", () => {
    const { markdown, passed } = summarise(merge([of("opzet", "passed"), stalled, of("rova", "failed")]), [])
    assert.isFalse(passed)
    assert.include(markdown, "1 of 2 live tests passed")
    assert.include(markdown, "- burgerportaal: its live tests did not finish")
    assert.include(markdown, "- rova: live: Testdorp")
  })

  it("names every package it was asked for, finished or not, so a task of a package no longer run can drop", () => {
    assert.deepStrictEqual(merge([of("opzet", "passed"), stalled, of("rova", "failed")]).packages, ["opzet", "burgerportaal", "rova"])
  })

  it("never passes a run on the packages that did finish", () => {
    const { markdown, passed } = summarise(merge([of("opzet", "passed"), stalled]), [])
    assert.isFalse(passed)
    assert.strictEqual(maintenanceSnapshot(markdown, "1").status, "incomplete")
  })

  it("never passes when Vitest failed outside any test, though every test passed", () => {
    const merged = merge([{ ...of("opzet", "passed"), exit: 1 }, { ...of("rova", "passed"), exit: 0 }])
    // live-run's own exit code comes from this, and the workflow hands that code to the summary.
    assert.isFalse(merged.success)
    const { markdown, passed } = summarise(merged, [])
    assert.isFalse(passed)
    assert.strictEqual(maintenanceSnapshot(markdown, "1").status, "incomplete")
  })

  it("never passes a package whose every live test was skipped", () => {
    // Vitest's own results for a package run whose tests all skipped: success, exit 0.
    const skipped = {
      package: "rova",
      results: {
        success: true,
        numFailedTests: 0,
        numFailedTestSuites: 0,
        testResults: [{ name: "/x/packages/rova/test/live.test.ts", status: "passed", assertionResults: [{ fullName: "live: Testdorp", status: "skipped" }] }]
      },
      exit: 0
    }
    const { markdown, passed } = summarise(merge([of("opzet", "passed"), skipped]), [])
    assert.isFalse(passed)
    assert.include(markdown, "- rova: none of its live tests ran")
    assert.strictEqual(maintenanceSnapshot(markdown, "1").status, "incomplete")
  })

  it("never passes a package, or a night, on the offline tests in its live.test.ts", () => {
    // Opzet's live.test.ts holds offline tests too: they run when every live test is skipped.
    const offlineOnly = (name: string) => ({
      package: name,
      results: {
        success: true,
        numFailedTests: 0,
        numFailedTestSuites: 0,
        testResults: [{
          name: `/x/packages/${name}/test/live.test.ts`,
          status: "passed",
          assertionResults: [
            { fullName: "guardUndated keeps a dated stream", ancestorTitles: ["guardUndated"], title: "keeps a dated stream", status: "passed" },
            { fullName: "live: every served municipality Testdorp", ancestorTitles: ["live: every served municipality"], title: "Testdorp", status: "skipped" }
          ]
        }]
      },
      exit: 0
    })
    const night = summarise(merge([of("rova", "passed"), offlineOnly("opzet")]), [])
    assert.isFalse(night.passed)
    assert.include(night.markdown, "- opzet: none of its live tests ran")
    assert.isFalse(summarise(merge([offlineOnly("opzet")]), []).passed, "a night whose only tests were offline")
  })

  it("names both an unreadable counts line and a package none of whose tests ran in the same night", () => {
    const skipped = {
      package: "rova",
      results: {
        success: true,
        numFailedTests: 0,
        numFailedTestSuites: 0,
        testResults: [{ name: "/x/packages/rova/test/live.test.ts", status: "passed", assertionResults: [{ fullName: "live: Testdorp", status: "skipped" }] }]
      },
      exit: 0
    }
    const { markdown, passed } = summarise({ ...merge([of("opzet", "passed"), skipped]), unreadableReports: 1 }, [])
    assert.isFalse(passed)
    assert.match(markdown, /^# Live check: FAILED \(incomplete\)\n/)
    assert.include(markdown, "1 line of the live tests' counts could not be read")
    assert.include(markdown, "- rova: none of its live tests ran")
    assert.strictEqual(maintenanceSnapshot(markdown, "1").status, "incomplete")
  })

  it("an unfinished package alone makes the run incomplete", () =>
    assert.isFalse(summarise({ ...of("opzet", "passed").results, unfinished: ["rova"] }, []).passed))

  it("is news on the issue when a package stops finishing", () => {
    const before = summarise(merge([of("opzet", "failed"), of("burgerportaal", "passed")]), []).markdown
    const after = summarise(merge([of("opzet", "failed"), stalled]), []).markdown
    assert.isTrue(failuresChanged(before, after))
  })
})

describe("live-summary: a package none of whose live tests ran", () => {
  // Nights where nothing failed. Each file draws whether it ran a live test; its other tests are ones that never
  // count: offline ones in any state, live ones skipped or pending. A file that ran gets one passed live test.
  const filler = Schema.Union([
    Schema.Struct({ describe: Schema.Literal("offline"), status: Schema.Literals(["passed", "skipped", "pending"]) }),
    Schema.Struct({ describe: Schema.Literals(["live", "live: Testdorp"]), status: Schema.Literals(["skipped", "pending"]) })
  ])
  const file = Schema.Struct({
    pkg: Schema.Literals(["opzet", "omrin", "rd4", "ximmio"]),
    ran: Schema.Boolean,
    live: Schema.Literals(["live", "live: Testdorp"]),
    at: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 8 })),
    others: Schema.Array(filler)
  })

  it.prop("passes exactly when every package ran a live test, and names each one that did not", { files: Schema.Array(file) }, ({ files }) => {
    const results = {
      success: true,
      numFailedTests: 0,
      numFailedTestSuites: 0,
      vitestExit: 0,
      testResults: files.map((f) => {
        const assertions = f.ran ? [...f.others.slice(0, f.at), { describe: f.live, status: "passed" }, ...f.others.slice(f.at)] : f.others
        return {
          name: `/x/packages/${f.pkg}/test/live.test.ts`,
          status: "passed",
          assertionResults: assertions.map((a) => ({ ancestorTitles: [a.describe], fullName: `${a.describe} Testdorp`, status: a.status }))
        }
      })
    }
    const { markdown, passed } = summarise(results, [])
    const packages = [...new Set(files.map((f) => f.pkg))]
    const none = packages.filter((pkg) => !files.some((f) => f.pkg === pkg && f.ran))
    assert.strictEqual(passed, packages.length > 0 && none.length === 0, markdown)
    for (const pkg of none) assert.include(markdown, `- ${pkg}: ${NONE_RAN}`)
  })
})

describe("live-run: pooled", () => {
  it("runs every item once, at most `width` at a time, and keeps their order", async () => {
    let running = 0
    let most = 0
    const results = await pooled([30, 10, 20, 5, 15], 2, async (ms) => {
      most = Math.max(most, ++running)
      await new Promise((resolve) => setTimeout(resolve, ms))
      running--
      return ms
    })
    assert.deepStrictEqual(results, [30, 10, 20, 5, 15])
    assert.strictEqual(most, 2)
  })
})

describe("live-run: runUntil", () => {
  it("gives the exit code of a command that ended by itself, and none otherwise", async () => {
    assert.strictEqual(await runUntil("sh", ["-c", "exit 0"], Date.now() + 10_000), 0)
    assert.strictEqual(await runUntil("sh", ["-c", "exit 1"], Date.now() + 10_000), 1)
    assert.isUndefined(await runUntil("sh", ["-c", "exit 0"], Date.now() - 1), "no time left: never started")
    assert.isUndefined(await runUntil("kliko-no-such-command", [], Date.now() + 10_000))
  })

  it("stops the command and everything it started at the deadline", async () => {
    const folder = mkdtempSync(join(tmpdir(), "live-run-test-"))
    const mark = join(folder, "still-running")
    try {
      assert.isUndefined(await runUntil("sh", ["-c", `(sleep 1; touch '${mark}') & wait`], Date.now() + 200))
      await new Promise((resolve) => setTimeout(resolve, 1_300))
      assert.isFalse(existsSync(mark), "the child's own child is stopped too")
    } finally {
      rmSync(folder, { recursive: true })
    }
  })

  it("stops what a command left behind when it ended by itself", async () => {
    const folder = mkdtempSync(join(tmpdir(), "live-run-test-"))
    const mark = join(folder, "still-running")
    try {
      assert.strictEqual(await runUntil("sh", ["-c", `(sleep 1; touch '${mark}') & exit 0`], Date.now() + 10_000), 0)
      await new Promise((resolve) => setTimeout(resolve, 1_300))
      assert.isFalse(existsSync(mark), "a package's leftover process never outlives it")
    } finally {
      rmSync(folder, { recursive: true })
    }
  })
})

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe("live-run: stopped from outside", () => {
  it.each(["SIGINT", "SIGTERM"] as const)("stops the running packages on %s", async (signal) => {
    const folder = mkdtempSync(join(tmpdir(), "live-run-test-"))
    const pidFile = join(folder, "pid")
    // A stand-in for `bunx vitest …`: notes its process id, then never ends.
    writeFileSync(join(folder, "bunx"), `#!/bin/sh\necho $$ > '${pidFile}'\nexec sleep 1000\n`)
    chmodSync(join(folder, "bunx"), 0o755)
    const script = fileURLToPath(new URL("../../../scripts/live-run.ts", import.meta.url))
    const run = spawn("bun", [script, join(folder, "results.json"), "1", "hangs"], {
      stdio: "ignore",
      env: { ...process.env, PATH: `${folder}${delimiter}${process.env["PATH"] ?? ""}` }
    })
    let pid: number | undefined
    try {
      const started = Date.now()
      while (!existsSync(pidFile) || readFileSync(pidFile, "utf8").trim() === "") {
        if (Date.now() - started > 10_000) assert.fail("the package never started")
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      pid = Number(readFileSync(pidFile, "utf8").trim())
      assert.isTrue(alive(pid))
      const exited = new Promise((resolve) => run.on("exit", resolve))
      run.kill(signal)
      await exited
      await new Promise((resolve) => setTimeout(resolve, 200))
      assert.isFalse(alive(pid), "the package stops with the run")
    } finally {
      run.kill("SIGKILL")
      // A failed run of this test must not leave the stand-in's `sleep` behind either.
      if (pid !== undefined && alive(pid)) process.kill(pid, "SIGKILL")
      rmSync(folder, { recursive: true })
    }
  }, 20_000)
})
