import { assert, describe, it } from "@effect/vitest"
import { maintenanceSnapshot, maintenanceTasks, type PriorRun, summarise } from "../../../scripts/live-summary.ts"

const results = (status: string, message: string) => ({
  testResults: [{
    name: "/repo/packages/opzet/test/live.test.ts",
    assertionResults: [{ status, fullName: "live: Testdorp", failureMessages: [message] }]
  }]
})
const failed = summarise(results("failed", "private failure detail"), [], 42, 6).markdown
const priors: ReadonlyArray<PriorRun> = [{ run: "101", text: JSON.stringify(maintenanceSnapshot(failed, "101")) }]
const legacy = (run: string, status: string, tasks: ReadonlyArray<{ readonly id: string; readonly firstRun: string }>) =>
  JSON.stringify({
    version: 1, run, status, seed: 1, samples: 6,
    tasks: tasks.map(({ id, firstRun }) => {
      const [verdict = "", label = ""] = id.split(" | ")
      return { id, firstRun, verdict, package: label.split(": ")[0] ?? null, check: label.split(": ").slice(1).join(": ") }
    })
  })

describe("live maintenance JSON", () => {
  it("uses the same check identity and first run as the issue despite duplicates and seed changes", () => {
    const repeated = failed.replace("- opzet: live: Testdorp", "- opzet: live: Testdorp\n- opzet: live: Testdorp")
    const snapshot = maintenanceSnapshot(repeated, "102", priors, 54, 6)
    assert.deepStrictEqual(snapshot, {
      version: 1, run: "102", status: "failed", seed: 54, samples: 6,
      previous: { run: "101", complete: true, problems: [] },
      tasks: [{ id: "Failing | opzet: live: Testdorp", firstRun: "101", verdict: "Failing", package: "opzet", check: "live: Testdorp", rechecked: true, lastRechecked: "102" }]
    })
    assert.include(maintenanceTasks(repeated, "102", priors), "| 101 | Failing | opzet: live: Testdorp | yes |")
  })

  it("starts a separate task on a verdict change", () => {
    const due = summarise(results("failed", "AssertionError: due: private detail"), []).markdown
    const snapshot = maintenanceSnapshot(due, "103", priors)
    assert.notInclude(JSON.stringify(snapshot), "private")
    assert.deepStrictEqual(snapshot.tasks, [
      { id: "Due | opzet: live: Testdorp", firstRun: "103", verdict: "Due", package: "opzet", check: "live: Testdorp", rechecked: true, lastRechecked: "103" }
    ])
  })

  it("keeps an invalid project name out of the replay parameters", () => {
    const malformed = failed.replace("- opzet:", "- ../../bad:")
    const snapshot = maintenanceSnapshot(malformed, "103")
    assert.strictEqual(snapshot.status, "failed")
    assert.isNull(snapshot.tasks[0]?.package)
    assert.isUndefined(snapshot.seed)
    assert.isUndefined(snapshot.samples)
  })

  it("distinguishes a passing run from missing results", () => {
    const passed = maintenanceSnapshot(summarise(results("passed", ""), []).markdown, "103", priors)
    assert.strictEqual(passed.status, "passed")
    assert.isEmpty(passed.tasks)
    assert.strictEqual(maintenanceSnapshot("# Live check: FAILED (no summary was written)", "103", priors).status, "incomplete")
    assert.strictEqual(maintenanceSnapshot(summarise({}, []).markdown, "103", priors).status, "incomplete")
  })
})

describe("live maintenance tasks a run did not judge", () => {
  /** One package's live test file with its tests' outcomes. */
  const file = (pkg: string, tests: Record<string, "passed" | "failed">) => ({
    name: `/repo/packages/${pkg}/test/live.test.ts`,
    assertionResults: Object.entries(tests).map(([fullName, status]) => ({ status, fullName, failureMessages: status === "failed" ? ["private detail"] : [] }))
  })
  const night = (files: ReadonlyArray<ReturnType<typeof file>>, unfinished: ReadonlyArray<string> = []) =>
    summarise({ testResults: files, unfinished }, [], 42, 6).markdown
  const rova = file("rova", { "live: Testdorp": "passed" })
  /** The issue table's rows: first run, ID and whether rechecked. */
  const table = (appendix: string) =>
    [...appendix.matchAll(/^\| (\d+) \| ((?:Due|Failing|Refused) \| .+) \| (yes|no, last in \d+) \|$/gm)].map((m) => `${m[1]} ${m[2]} ${m[3]}`)
  const rows = (snapshot: ReturnType<typeof maintenanceSnapshot>) =>
    snapshot.tasks.map((t) => `${t.firstRun} ${t.id} ${t.rechecked ? "yes" : `no, last in ${t.lastRechecked}`}`)

  it("replays failed, cancelled without a summary, partial, failed and passed, each run reading the last one's snapshot", () => {
    const nights = [
      { run: "101", summary: night([file("opzet", { "live: Testdorp": "failed" }), file("burgerportaal", { "live: Teststad": "failed" }), rova]) },
      // Cancelled: the workflow writes this stub (or nothing) and leaves the issue body as it was.
      { run: "102", summary: "# Live check: FAILED (no summary was written)\n" },
      // BurgerPortaal stopped at the time limit; Opzet ran and still fails.
      { run: "103", summary: night([file("opzet", { "live: Testdorp": "failed" }), rova], ["burgerportaal"]) },
      { run: "104", summary: night([file("opzet", { "live: Testdorp": "passed" }), file("burgerportaal", { "live: Teststad": "failed" }), rova]) },
      { run: "105", summary: night([file("opzet", { "live: Testdorp": "passed" }), file("burgerportaal", { "live: Teststad": "passed" }), rova]) }
    ]
    let history: ReadonlyArray<PriorRun> = []
    const seen: Array<{ readonly status: string; readonly rows: ReadonlyArray<string> }> = []
    for (const { run, summary } of nights) {
      const snapshot = maintenanceSnapshot(summary, run, history)
      assert.isTrue(snapshot.previous.complete || run === "101", `run ${run} found the open tasks before it`)
      // The issue's table and the artifact agree, row for row.
      if (snapshot.tasks.length > 0) assert.deepStrictEqual(table(maintenanceTasks(summary, run, history)), rows(snapshot), run)
      seen.push({ status: snapshot.status, rows: rows(snapshot) })
      history = [{ run, text: JSON.stringify(snapshot) }, ...history]
    }
    assert.deepStrictEqual(seen, [
      { status: "failed", rows: ["101 Failing | burgerportaal: live: Teststad yes", "101 Failing | opzet: live: Testdorp yes"] },
      // Nothing judged: both stay open, never a pass and never new.
      { status: "incomplete", rows: ["101 Failing | burgerportaal: live: Teststad no, last in 101", "101 Failing | opzet: live: Testdorp no, last in 101"] },
      // Opzet rechecked; BurgerPortaal's check carried, beside its "did not finish".
      {
        status: "incomplete",
        rows: [
          "103 Failing | burgerportaal: its live tests did not finish yes",
          "101 Failing | burgerportaal: live: Teststad no, last in 101",
          "101 Failing | opzet: live: Testdorp yes"
        ]
      },
      // Opzet's check passed and drops out; BurgerPortaal's keeps its first run.
      { status: "failed", rows: ["101 Failing | burgerportaal: live: Teststad yes"] },
      { status: "passed", rows: [] }
    ])
  })

  it("carries every task when the run wrote no summary or no package ran", () => {
    for (const summary of ["", "# Live check: FAILED (no summary was written)\n", summarise({}, []).markdown]) {
      const snapshot = maintenanceSnapshot(summary, "102", priors)
      assert.strictEqual(snapshot.status, "incomplete")
      assert.deepStrictEqual(snapshot.tasks.map((t) => [t.id, t.firstRun, t.rechecked, t.lastRechecked]), [["Failing | opzet: live: Testdorp", "101", false, "101"]], summary)
    }
  })

  it("carries every task of an incomplete run that names no package, and none of a complete run's", () => {
    // vitest counted a failure no assertion shows: which check it was is not known.
    const unexplained = summarise({ ...results("passed", ""), numFailedTests: 1 }, []).markdown
    assert.deepStrictEqual(maintenanceSnapshot(unexplained, "102", priors).tasks.map((t) => t.rechecked), [false])
    // A complete run that no longer has the package: its check no longer exists.
    assert.isEmpty(maintenanceSnapshot(night([rova]), "102", priors).tasks)
  })

  it("reads past a snapshot from before carry-over that an incomplete run wrote", () => {
    // Like run 51304589206: cancelled, no summary, so no tasks, which is not "no tasks".
    const history = [
      { run: "201", text: legacy("201", "incomplete", []) },
      { run: "200", text: legacy("200", "failed", [{ id: "Failing | opzet: live: Testdorp", firstRun: "150" }]) }
    ]
    const snapshot = maintenanceSnapshot("", "202", history)
    assert.deepStrictEqual(snapshot.previous, { run: "201", complete: true, problems: [] })
    assert.deepStrictEqual(snapshot.tasks.map((t) => [t.firstRun, t.rechecked, t.lastRechecked]), [["150", false, "200"]])
    // An incomplete one from before carry-over that named its unfinished package: the rest came from its own run.
    const partial = [
      { run: "201", text: legacy("201", "incomplete", [{ id: "Failing | rova: its live tests did not finish", firstRun: "201" }, { id: "Failing | irado: live: Testdorp", firstRun: "190" }]) },
      { run: "200", text: legacy("200", "failed", [{ id: "Failing | rova: live: Testdorp", firstRun: "150" }, { id: "Failing | opzet: live: Testdorp", firstRun: "150" }]) }
    ]
    assert.deepStrictEqual(maintenanceSnapshot("", "202", partial).tasks.map((t) => `${t.firstRun} ${t.id} ${t.lastRechecked}`), [
      "190 Failing | irado: live: Testdorp 201",
      "201 Failing | rova: its live tests did not finish 201",
      "150 Failing | rova: live: Testdorp 200"
    ])
  })

  it("reports a missing, unreadable or unlisted earlier snapshot, never reading it as no tasks", () => {
    const missing = maintenanceSnapshot("", "102", [{ run: "101", text: undefined }])
    assert.deepStrictEqual(missing.previous, { run: null, complete: false, problems: [{ run: "101", problem: "missing" }] })
    const unlisted = maintenanceSnapshot("", "102", undefined)
    assert.deepStrictEqual(unlisted.previous, { run: null, complete: false, problems: [{ run: null, problem: "unlisted" }] })
    // A newer unreadable one is reported, and the older readable one still used.
    const tampered = JSON.stringify({ ...JSON.parse(priors[0]?.text ?? ""), run: "102", tasks: [{ ...maintenanceSnapshot(failed, "102").tasks[0], firstRun: "private" }] })
    const walked = maintenanceSnapshot(failed, "103", [{ run: "102", text: tampered }, ...priors, { run: "100", text: "{" }])
    // Not complete: a task the skipped run opened may be missing.
    assert.deepStrictEqual(walked.previous, { run: "101", complete: false, problems: [{ run: "102", problem: "unreadable" }] })
    assert.strictEqual(walked.tasks[0]?.firstRun, "101")
    assert.notInclude(JSON.stringify(walked), "private")
    // The issue says so.
    assert.include(maintenanceTasks(failed, "102", [{ run: "101", text: undefined }]), "The earlier tasks are not fully known: run 101's snapshot is missing.")
    assert.include(maintenanceTasks(failed, "103", [{ run: "102", text: undefined }, ...priors]), "The earlier tasks are not fully known: run 102's snapshot is missing (read: run 101).")
    assert.notInclude(maintenanceTasks(failed, "102", priors), "not fully known")
  })

  it("scrubs every carried label again, so no digit run, postcode, pipe or line break reaches the issue or the artifact", () => {
    const planted = legacy("101", "failed", [{ id: "Failing | opzet: live: Teststraat 12, 0000ZZ Testdorp", firstRun: "101" }])
      .replace("Testdorp\"", "Testdorp | x\\ny\"")
    const snapshot = maintenanceSnapshot("", "102", [{ run: "101", text: planted }])
    const task = snapshot.tasks[0]
    assert.strictEqual(task?.id, "Failing | opzet: live: Teststraat #, ####XX Testdorp  /  x y")
    assert.strictEqual(task?.check, "live: Teststraat #, ####XX Testdorp  /  x y")
    const output = JSON.stringify(snapshot.tasks) + maintenanceTasks("", "102", [{ run: "101", text: planted }])
    assert.notMatch(output.replaceAll("101", "").replaceAll("102", ""), /\d|0000ZZ/)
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
    assert.strictEqual(maintenanceSnapshot(summary.markdown, "104", priors).status, "incomplete")
  })

  it("reports ordinary failed assertions as failed rather than incomplete", () => {
    const result = { ...results("failed", ""), success: false, numFailedTests: 1, numFailedTestSuites: 1, vitestExit: 1 }
    assert.strictEqual(maintenanceSnapshot(summarise(result, []).markdown, "104", priors).status, "failed")
  })

  it("keeps actionable failures when a different suite fails to load", () => {
    const result = { testResults: [...results("failed", "").testResults, broken] }
    const snapshot = maintenanceSnapshot(summarise(result, []).markdown, "104", priors)
    assert.strictEqual(snapshot.status, "incomplete")
    assert.deepStrictEqual(snapshot.tasks.map((task) => task.id), ["Failing | opzet: live: Testdorp", "Failing | rova: none of its live tests ran"])
  })
})
