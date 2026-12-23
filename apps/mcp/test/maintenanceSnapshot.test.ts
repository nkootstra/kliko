import { assert, describe, it } from "@effect/vitest"
import { maintenanceSnapshot, maintenanceTasks, summarise } from "../../../scripts/live-summary.ts"

const results = (status: string, message: string) => ({
  testResults: [{
    name: "/repo/packages/opzet/test/live.test.ts",
    assertionResults: [{ status, fullName: "live: Testdorp", failureMessages: [message] }]
  }]
})
const failed = summarise(results("failed", "private failure detail"), [], 42, 6).markdown
const previous = failed + maintenanceTasks("", failed, "101")

describe("live maintenance JSON", () => {
  it("uses the same check identity and first run as the issue despite duplicates and seed changes", () => {
    const repeated = failed.replace("- opzet: live: Testdorp", "- opzet: live: Testdorp\n- opzet: live: Testdorp")
    const snapshot = maintenanceSnapshot(previous, repeated, "102", 54, 6)
    assert.deepStrictEqual(snapshot, {
      version: 1, run: "102", status: "failed", seed: 54, samples: 6,
      tasks: [{ id: "Failing | opzet: live: Testdorp", firstRun: "101", verdict: "Failing", package: "opzet", check: "live: Testdorp" }]
    })
    assert.deepStrictEqual(snapshot.tasks, maintenanceSnapshot("", failed, "101", 42, 6).tasks)
  })

  it("starts a separate task on a verdict change and never carries over editable text", () => {
    const due = summarise(results("failed", "AssertionError: due: private detail"), []).markdown
    const snapshot = maintenanceSnapshot(previous.replace("101 |", "private |"), due, "103")
    assert.notInclude(JSON.stringify(snapshot), "private")
    assert.deepStrictEqual(snapshot.tasks, [
      { id: "Due | opzet: live: Testdorp", firstRun: "103", verdict: "Due", package: "opzet", check: "live: Testdorp" }
    ])
  })

  it("keeps an invalid project name out of the replay parameters", () => {
    const malformed = failed.replace("- opzet:", "- ../../bad:")
    const snapshot = maintenanceSnapshot("", malformed, "103")
    assert.strictEqual(snapshot.status, "failed")
    assert.isNull(snapshot.tasks[0]?.package)
    assert.isUndefined(snapshot.seed)
    assert.isUndefined(snapshot.samples)
  })

  it("distinguishes a passing run from missing results", () => {
    const passed = maintenanceSnapshot(previous, summarise(results("passed", ""), []).markdown, "103")
    assert.strictEqual(passed.status, "passed")
    assert.isEmpty(passed.tasks)
    assert.strictEqual(maintenanceSnapshot(previous, "# Live check: FAILED (no summary was written)", "103").status, "incomplete")
    assert.strictEqual(maintenanceSnapshot(previous, summarise({}, []).markdown, "103").status, "incomplete")
  })
})

describe("incomplete live runs", () => {
  const clean = results("passed", "")
  const broken = { name: "/repo/packages/rova/test/live.test.ts", status: "failed", assertionResults: [], message: "private details" }

  it.each([
    { ...clean, testResults: [...clean.testResults, broken] },
    { ...clean, success: false },
    { ...clean, numFailedTestSuites: 1 },
    { ...clean, numFailedTests: 1 },
    { ...clean, vitestExit: 1 }
  ])("cannot close an issue on passing assertions alone", (result) => {
    const summary = summarise(result, [])
    assert.isFalse(summary.passed)
    assert.notInclude(summary.markdown, "private details")
    assert.strictEqual(maintenanceSnapshot(previous, summary.markdown, "104").status, "incomplete")
  })

  it("reports ordinary failed assertions as failed rather than incomplete", () => {
    const result = { ...results("failed", ""), success: false, numFailedTests: 1, numFailedTestSuites: 1, vitestExit: 1 }
    assert.strictEqual(maintenanceSnapshot(previous, summarise(result, []).markdown, "104").status, "failed")
  })

  it("keeps actionable failures when a different suite fails to load", () => {
    const result = { testResults: [...results("failed", "").testResults, broken] }
    const snapshot = maintenanceSnapshot(previous, summarise(result, []).markdown, "104")
    assert.strictEqual(snapshot.status, "incomplete")
    assert.deepStrictEqual(snapshot.tasks.map((task) => task.id), ["Failing | opzet: live: Testdorp", "Failing | rova: none of its live tests ran"])
  })
})
