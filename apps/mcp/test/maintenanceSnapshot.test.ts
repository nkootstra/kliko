import { assert, describe, it } from "@effect/vitest"
import { existsSync, readFileSync } from "node:fs"
import * as Schema from "effect/Schema"
import { maintenanceSnapshot, maintenanceTasks, openBefore, type PriorRun, summarise } from "../../../scripts/live-summary.ts"

const results = (status: string, message: string) => ({
  testResults: [{
    name: "/repo/packages/opzet/test/live.test.ts",
    assertionResults: [{ status, fullName: "live: Testdorp", failureMessages: [message] }]
  }]
})
const failed = summarise(results("failed", "private failure detail"), [], 42, 6).markdown
const priors: ReadonlyArray<PriorRun> = [{ run: "101", text: JSON.stringify(maintenanceSnapshot(failed, "101", [])) }]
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
    const snapshot = maintenanceSnapshot(repeated, "102", priors, 54, 6, results("failed", ""))
    assert.deepStrictEqual(snapshot, {
      version: 1, run: "102", status: "failed", seed: 54, samples: 6,
      previous: { run: "101", complete: true, problems: [] },
      tasks: [{
        id: "Failing | opzet: live: Testdorp", firstRun: "101", verdict: "Failing", package: "opzet", check: "live: Testdorp", rechecked: true, lastRechecked: "102",
        rerun: "live: Testdorp", docs: { readme: "packages/opzet/README.md", verification: "packages/opzet/VERIFICATION.md" }, seed: 54, samples: 6
      }]
    })
    assert.include(maintenanceTasks(repeated, "102", priors, results("failed", "")), "| 101 | Failing | opzet: live: Testdorp | yes, in 102 |")
  })

  it("starts a separate task on a verdict change", () => {
    const tonight = results("failed", "AssertionError: due: private detail")
    const due = summarise(tonight, []).markdown
    const snapshot = maintenanceSnapshot(due, "103", priors, undefined, undefined, tonight)
    assert.notInclude(JSON.stringify(snapshot), "private")
    assert.deepStrictEqual(snapshot.tasks, [
      {
        id: "Due | opzet: live: Testdorp", firstRun: "103", verdict: "Due", package: "opzet", check: "live: Testdorp", rechecked: true, lastRechecked: "103",
        // No seed, so no rerun command was printed.
        rerun: null, docs: { readme: "packages/opzet/README.md", verification: "packages/opzet/VERIFICATION.md" }
      }
    ])
  })

  it("keeps an invalid project name out of the replay parameters", () => {
    const malformed = failed.replace("- opzet:", "- ../../bad:")
    const snapshot = maintenanceSnapshot(malformed, "103")
    assert.strictEqual(snapshot.status, "failed")
    assert.isNull(snapshot.tasks[0]?.package)
    assert.isNull(snapshot.tasks[0]?.docs)
    assert.isUndefined(snapshot.seed)
    assert.isUndefined(snapshot.samples)
  })

  it("distinguishes a passing run from missing results", () => {
    const passed = maintenanceSnapshot(summarise(results("passed", ""), []).markdown, "103", priors, undefined, undefined, results("passed", ""))
    assert.strictEqual(passed.status, "passed")
    assert.isEmpty(passed.tasks)
    assert.strictEqual(maintenanceSnapshot("# Live check: FAILED (no summary was written)", "103", priors).status, "incomplete")
    assert.strictEqual(maintenanceSnapshot(summarise({}, []).markdown, "103", priors).status, "incomplete")
  })
})

describe("live maintenance tasks a run did not judge", () => {
  type Status = "passed" | "failed" | "skipped"
  /** One package's live test file with its tests' outcomes. */
  const file = (pkg: string, tests: Record<string, Status>, status?: string) => ({
    name: `/repo/packages/${pkg}/test/live.test.ts`,
    ...(status === undefined ? {} : { status }),
    assertionResults: Object.entries(tests).map(([fullName, s]) => ({ status: s, fullName, failureMessages: s === "failed" ? ["private detail"] : [] }))
  })
  /** A night as the workflow has it: the summary and the results it was written from. */
  const night = (files: ReadonlyArray<ReturnType<typeof file>>, unfinished: ReadonlyArray<string> = []) => {
    const results = { testResults: files, unfinished }
    return { summary: summarise(results, [], 42, 6).markdown, results }
  }
  const rova = file("rova", { "live: Testdorp": "passed" })
  /** The issue table's rows: first run, ID and whether rechecked, each with its run. */
  const table = (appendix: string) =>
    [...appendix.matchAll(/^\| (\d+) \| ((?:Due|Failing|Refused) \| .+) \| ((?:yes, in|no, last in) \d+) \|$/gm)].map((m) => `${m[1]} ${m[2]} ${m[3]}`)
  const rows = (snapshot: ReturnType<typeof maintenanceSnapshot>) =>
    snapshot.tasks.map((t) => `${t.firstRun} ${t.id} ${t.rechecked ? "yes, in" : "no, last in"} ${t.lastRechecked}`)
  /** Runs the nights one after another, each reading the snapshots before it; each night's status and rows. */
  const replay = (nights: ReadonlyArray<{ readonly run: string; readonly summary: string; readonly results?: ReturnType<typeof night>["results"] }>, start: ReadonlyArray<PriorRun> = []) => {
    let history = start
    return nights.map(({ run, summary, results }) => {
      const snapshot = maintenanceSnapshot(summary, run, history, 42, 6, results)
      // The issue's table and the artifact agree, row for row.
      if (snapshot.tasks.length > 0) assert.deepStrictEqual(table(maintenanceTasks(summary, run, history, results)), rows(snapshot), run)
      history = [{ run, text: JSON.stringify(snapshot) }, ...history]
      return { status: snapshot.status, rows: rows(snapshot) }
    })
  }

  it("replays failed, cancelled without a summary, partial, failed and passed, each run reading the last one's snapshot", () => {
    assert.deepStrictEqual(replay([
      { run: "101", ...night([file("opzet", { "live: Testdorp": "failed" }), file("burgerportaal", { "live: Teststad": "failed" }), rova]) },
      // Cancelled: the workflow writes this stub (or nothing) and leaves the issue body as it was.
      { run: "102", summary: "# Live check: FAILED (no summary was written)\n" },
      // BurgerPortaal stopped at the time limit; Opzet ran and still fails.
      { run: "103", ...night([file("opzet", { "live: Testdorp": "failed" }), rova], ["burgerportaal"]) },
      { run: "104", ...night([file("opzet", { "live: Testdorp": "passed" }), file("burgerportaal", { "live: Teststad": "failed" }), rova]) },
      { run: "105", ...night([file("opzet", { "live: Testdorp": "passed" }), file("burgerportaal", { "live: Teststad": "passed" }), rova]) }
    ]), [
      { status: "failed", rows: ["101 Failing | burgerportaal: live: Teststad yes, in 101", "101 Failing | opzet: live: Testdorp yes, in 101"] },
      // Nothing judged: both stay open, never a pass and never new.
      { status: "incomplete", rows: ["101 Failing | burgerportaal: live: Teststad no, last in 101", "101 Failing | opzet: live: Testdorp no, last in 101"] },
      // Opzet rechecked; BurgerPortaal's check carried, beside its "did not finish".
      {
        status: "incomplete",
        rows: [
          "103 Failing | burgerportaal: its live tests did not finish yes, in 103",
          "101 Failing | burgerportaal: live: Teststad no, last in 101",
          "101 Failing | opzet: live: Testdorp yes, in 103"
        ]
      },
      // Opzet's check passed and drops out; BurgerPortaal's keeps its first run.
      { status: "failed", rows: ["101 Failing | burgerportaal: live: Teststad yes, in 104"] },
      { status: "passed", rows: [] }
    ])
  })

  it("keeps a package whose name has a digit: rd4's tasks carry over like any other", () => {
    const old = legacy("100", "failed", [{ id: "Failing | rd4: live: Testdorp", firstRun: "90" }, { id: "Failing | burgerportaal: live: Teststad", firstRun: "90" }])
    const both = night([rova], ["rd4", "burgerportaal"])
    assert.deepStrictEqual(replay([{ run: "101", ...both }], [{ run: "100", text: old }]), [{
      status: "incomplete",
      rows: [
        "101 Failing | burgerportaal: its live tests did not finish yes, in 101",
        "90 Failing | burgerportaal: live: Teststad no, last in 100",
        "101 Failing | rd4: its live tests did not finish yes, in 101",
        "90 Failing | rd4: live: Testdorp no, last in 100"
      ]
    }])
    const task = maintenanceSnapshot(both.summary, "101", [{ run: "100", text: old }], 42, 6, both.results).tasks.find((t) => t.check === "live: Testdorp")
    assert.strictEqual(task?.package, "rd4")
  })

  it("keeps a task whose test was skipped, and closes nothing on a passing night that skipped it", () => {
    // Amsterdam's weekly survey: fails on Monday, skipped from Tuesday, passes the next Monday.
    const weekly = "live: Amsterdam weekly survey"
    const amsterdam = (status: Status) => file("amsterdam", { "live: Amsterdam": "passed", [weekly]: status })
    assert.deepStrictEqual(replay([
      { run: "101", ...night([amsterdam("failed"), rova]) },
      { run: "102", ...night([amsterdam("skipped"), rova]) },
      { run: "103", ...night([amsterdam("skipped"), rova]) },
      { run: "108", ...night([amsterdam("passed"), rova]) }
    ]), [
      { status: "failed", rows: [`101 Failing | amsterdam: ${weekly} yes, in 101`] },
      // The run passed (it stays green), but it proves nothing about the skipped check: incomplete, so the issue stays open.
      { status: "incomplete", rows: [`101 Failing | amsterdam: ${weekly} no, last in 101`] },
      { status: "incomplete", rows: [`101 Failing | amsterdam: ${weekly} no, last in 101`] },
      { status: "passed", rows: [] }
    ])
    assert.match(night([amsterdam("skipped"), rova]).summary, /^# Live check: passed\n/)
  })

  it("keeps a task when its test did not run for any other reason, and drops it once the test is gone", () => {
    const start = [{ run: "100", text: legacy("100", "failed", [{ id: "Failing | burgerportaal: live: Teststad", firstRun: "90" }]) }]
    // Its own "none of its live tests ran" line, where that holds, is a task of its own: left out here.
    const after = (...files: ReadonlyArray<ReturnType<typeof file>>) => replay([{ run: "101", ...night([...files, rova]) }], start)[0]?.rows.filter((r) => !r.includes("none of its"))
    const kept = ["90 Failing | burgerportaal: live: Teststad no, last in 100"]
    // `ctx.skip`, or a `beforeAll` that failed and left its tests skipped.
    assert.deepStrictEqual(after(file("burgerportaal", { "live: Teststad": "skipped", "live: Testdorp": "passed" })), kept)
    assert.deepStrictEqual(after(file("burgerportaal", { "live: Teststad": "skipped" }, "failed")), kept)
    // The file failed to load: none of its names are known.
    assert.deepStrictEqual(after(file("burgerportaal", {}, "failed")), kept)
    // A package with no results at all: nothing is known.
    assert.deepStrictEqual(after(), kept)
    // Its package ran in full and has no such test any more (renamed): the check no longer exists.
    assert.deepStrictEqual(after(file("burgerportaal", { "live: Testdorp": "passed" })), [])
    // A named cause beside an unnamed one (a failure no assertion shows): still per test.
    const mixed = { testResults: [file("burgerportaal", { "live: Teststad": "skipped" }), rova], unfinished: ["opzet"], numFailedTests: 1 }
    assert.deepStrictEqual(replay([{ run: "101", summary: summarise(mixed, [], 42, 6).markdown, results: mixed }], start)[0]?.rows.filter((r) => r.includes("Teststad")), kept)
  })

  it("keeps a Refused task whose test was skipped: its line's PDOK status is no part of the test's name", () => {
    const refused = (status: Status, message = "SampleShort: refused by PDOK: HTTP 429"): ReturnType<typeof file> => ({
      name: "/repo/packages/opzet/test/live.test.ts",
      assertionResults: [{ status, fullName: "live: Testdorp", failureMessages: status === "failed" ? [message] : [] }, { status: "passed", fullName: "live: Teststad", failureMessages: [] }]
    })
    assert.deepStrictEqual(replay([{ run: "101", ...night([refused("failed"), rova]) }, { run: "102", ...night([refused("skipped"), rova]) }]), [
      { status: "failed", rows: ["101 Refused | opzet: live: Testdorp (HTTP 429) yes, in 101"] },
      { status: "incomplete", rows: ["101 Refused | opzet: live: Testdorp (HTTP 429) no, last in 101"] }
    ])
  })

  it("drops a task no test can carry any more: its package was not asked for, or its label names none", () => {
    const start = [{
      run: "100",
      text: legacy("100", "failed", [{ id: "Failing | gone: live: Testdorp", firstRun: "90" }, { id: "Failing | rova: live: Teststad", firstRun: "90" }])
        .replace("\"package\":\"rova\"", "\"package\":null").replace("Failing | rova: live: Teststad", "Failing | ../bad: live: Teststad")
    }]
    const tonight = { testResults: [rova], unfinished: [], packages: ["rova"] }
    const summary = summarise(tonight, [], 42, 6).markdown
    const snapshot = maintenanceSnapshot(summary, "101", start, 42, 6, tonight)
    assert.deepStrictEqual(snapshot.tasks, [])
    assert.strictEqual(snapshot.status, "passed", "a passing night has a way out")
    // Without the list of packages asked for (an older live-run), a package with no results keeps its task.
    assert.lengthOf(maintenanceSnapshot(summary, "101", start, 42, 6, { testResults: [rova], unfinished: [] }).tasks, 1)
  })

  it("passes a passing night only when the earlier tasks are known: none at all and expired ones count as known", () => {
    const tonight = night([rova])
    const status = (priors: ReadonlyArray<PriorRun> | undefined) => maintenanceSnapshot(tonight.summary, "102", priors, 42, 6, tonight.results).status
    assert.strictEqual(status(undefined), "incomplete", "the earlier runs could not be listed")
    assert.strictEqual(status([{ run: "101", text: undefined }]), "incomplete", "a snapshot that exists could not be downloaded")
    assert.strictEqual(status([{ run: "101", text: "{" }]), "incomplete", "unreadable")
    assert.strictEqual(status([{ run: "101", text: undefined }, ...priors]), "incomplete", "a newer one lost, an older one read")
    // The way out: no earlier run, or none with a snapshot left (never kept, or expired).
    assert.strictEqual(status([]), "passed")
    assert.strictEqual(status([{ run: "101", text: undefined, absent: true }, { run: "100", text: undefined, absent: true }]), "passed")
    // An incomplete night says why in the issue even without a task.
    assert.include(maintenanceTasks(tonight.summary, "102", undefined, tonight.results), "the earlier runs could not be listed")
  })

  it("keeps a passing night incomplete when a run newer than the snapshot read kept no snapshot", () => {
    // Run 199 failed Amsterdam's weekly survey and kept no live-tasks artifact; 198's snapshot is read and complete;
    // tonight the weekly survey is skipped and the rest passes. 199's failure must not vanish and close the issue.
    const weekly = "live: Amsterdam weekly survey"
    const amsterdam = (status: Status) => file("amsterdam", { "live: Amsterdam": "passed", [weekly]: status })
    const before = night([amsterdam("passed"), rova])
    const history = [
      { run: "199", text: undefined, absent: true },
      { run: "198", text: JSON.stringify(maintenanceSnapshot(before.summary, "198", [], 42, 6, before.results)) }
    ]
    const tonight = night([amsterdam("skipped"), rova])
    const snapshot = maintenanceSnapshot(tonight.summary, "200", history, 42, 6, tonight.results)
    assert.deepStrictEqual(snapshot.previous, { run: "198", complete: false, problems: [{ run: "199", problem: "absent" }] })
    assert.strictEqual(snapshot.status, "incomplete")
    assert.include(maintenanceTasks(tonight.summary, "200", history, tonight.results), "run 199 kept no snapshot (read: run 198)")
    // Every such run counts; with no snapshot read at all, none is a problem (nothing earlier to know).
    assert.deepStrictEqual(openBefore([{ run: "201", text: undefined, absent: true }, ...history]).previous.problems, [
      { run: "201", problem: "absent" },
      { run: "199", problem: "absent" }
    ])
    assert.deepStrictEqual(openBefore([history[0]!]).previous, { run: null, complete: true, problems: [] })
  })

  it("keeps the gap through a failing night, which skipped the weekly test, until the run without a snapshot leaves the window", () => {
    const weekly = "live: Amsterdam weekly survey"
    const amsterdam = (status: Status) => file("amsterdam", { "live: Amsterdam": "passed", [weekly]: status })
    const opzet = (status: Status) => file("opzet", { "live: Testdorp": status })
    // The workflow reads the last 7 completed runs, newest first; run 2 kept no snapshot.
    let history: Array<PriorRun> = []
    const run = (n: number, tonight: ReturnType<typeof night> | undefined) => {
      const snapshot = tonight === undefined ? undefined : maintenanceSnapshot(tonight.summary, String(n), history.slice(0, 7), 42, 6, tonight.results)
      history = [snapshot === undefined ? { run: String(n), text: undefined, absent: true } : { run: String(n), text: JSON.stringify(snapshot) }, ...history]
      return snapshot
    }
    assert.strictEqual(run(1, night([amsterdam("passed"), opzet("passed"), rova]))?.status, "passed")
    run(2, undefined) // The weekly survey failed; no snapshot was kept.
    const third = run(3, night([amsterdam("skipped"), opzet("failed"), rova]))
    assert.strictEqual(third?.status, "failed")
    assert.isFalse(third?.previous.complete)
    // The failing night judged Opzet, not the weekly survey: run 2's failure may still be open.
    const fourth = run(4, night([amsterdam("skipped"), opzet("passed"), rova]))
    assert.strictEqual(fourth?.status, "incomplete")
    assert.deepStrictEqual(fourth?.previous.problems, [{ run: "2", problem: "absent" }])
    // Failing nights in between, then passing nights: incomplete while run 2 is among the 7 runs read, passed after.
    for (const n of [5, 6, 7, 8]) assert.strictEqual(run(n, night([amsterdam("skipped"), opzet("failed"), rova]))?.status, "failed")
    const ninth = run(9, night([amsterdam("skipped"), opzet("passed"), rova]))
    assert.strictEqual(ninth?.status, "incomplete", "run 2 is still read")
    assert.deepStrictEqual(ninth?.tasks, [])
    const tenth = run(10, night([amsterdam("skipped"), opzet("passed"), rova]))
    assert.deepStrictEqual(tenth?.previous, { run: "9", complete: true, problems: [] })
    assert.strictEqual(tenth?.status, "passed", "run 2 left the window: the known limit, the skipped survey's task is lost")
  })

  it("carries every task when the run wrote no summary, or its results are missing", () => {
    for (const summary of ["", "# Live check: FAILED (no summary was written)\n", summarise({}, []).markdown, summarise(results("passed", ""), []).markdown]) {
      const snapshot = maintenanceSnapshot(summary, "102", priors)
      assert.strictEqual(snapshot.status, "incomplete")
      assert.deepStrictEqual(snapshot.tasks.map((t) => [t.id, t.firstRun, t.rechecked, t.lastRechecked]), [["Failing | opzet: live: Testdorp", "101", false, "101"]], summary)
    }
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
    // The draw (`seed`, `samples`) is the only number a task carries besides run numbers: exactly run 101's, nothing else.
    assert.include(task ?? {}, { seed: 1, samples: 6 })
    const output = JSON.stringify(snapshot.tasks.map(({ seed: _seed, samples: _samples, ...rest }) => rest)) + maintenanceTasks("", "102", [{ run: "101", text: planted }])
    assert.notMatch(output.replaceAll("101", "").replaceAll("102", ""), /\d|0000ZZ/)
  })
})

describe("live maintenance tasks: rerun and docs", () => {
  const nested = (ancestorTitles: ReadonlyArray<string>, title: string, message = "private detail") =>
    ({ status: "failed", fullName: [...ancestorTitles, title].join(" "), ancestorTitles, title, failureMessages: [message] })
  const run = (assertionResults: ReadonlyArray<ReturnType<typeof nested>>, seed: number | null = 42) =>
    summarise({ testResults: [{ name: "/repo/packages/opzet/test/live.test.ts", assertionResults }] }, [], seed ?? undefined, 6).markdown

  it("gives each task the rerun pattern the summary printed for it, nested describes joined by \" > \"", () => {
    const snapshot = maintenanceSnapshot(run([nested(["live: every served municipality", "zrd"], "zrd: Testdorp 12"), nested(["live: Teststad (watch)"], "is due")]), "101")
    assert.deepStrictEqual(Object.fromEntries(snapshot.tasks.map((t) => [t.check, t.rerun])), {
      "live: every served municipality zrd zrd: Testdorp #": "live: every served municipality > zrd > zrd: Testdorp \\d+",
      "live: Teststad (watch) is due": "live: Teststad \\(watch\\) > is due"
    })
    // Pasted into `-t "<pattern>"` by a consumer: no digit, nothing a shell reads inside double quotes.
    for (const task of snapshot.tasks) assert.notMatch(task.rerun ?? "", /[\d$`"!]/)
  })

  it("leaves rerun empty when none was printed, or two patterns fit the same name", () => {
    assert.isNull(maintenanceSnapshot(run([nested(["live"], "Testdorp")], null), "101").tasks[0]?.rerun, "no seed, no commands")
    const refused = run([nested(["live"], "Testdorp", "SampleShort: refused by PDOK: HTTP 429")])
    assert.isNull(maintenanceSnapshot(refused, "101").tasks[0]?.rerun, "a refused package is never rerun")
    const twins = run([nested(["live: a", "b c"], "d"), nested(["live: a b", "c"], "d")])
    assert.deepStrictEqual(maintenanceSnapshot(twins, "101").tasks.map((t) => [t.check, t.rerun]), [["live: a b c d", null]])
  })

  it("keeps a carried task's rerun and docs, and refuses an earlier snapshot whose rerun a shell would read", () => {
    const first = maintenanceSnapshot(run([nested(["live"], "Testdorp")]), "101")
    const carried = maintenanceSnapshot("", "102", [{ run: "101", text: JSON.stringify(first) }])
    assert.deepStrictEqual(carried.tasks.map((t) => [t.rechecked, t.rerun, t.docs?.verification]), [[false, "live > Testdorp", "packages/opzet/VERIFICATION.md"]])
    for (const rerun of ["live > Testdorp\"; rm -rf ~; \"", "live > $(id)", "live > Testdorp 12"]) {
      const planted = JSON.stringify({ ...first, tasks: [{ ...first.tasks[0], rerun }] })
      assert.deepStrictEqual(maintenanceSnapshot("", "102", [{ run: "101", text: planted }]).previous.problems, [{ run: "101", problem: "unreadable" }], rerun)
    }
  })

  it("drops a carried task's rerun on a night PDOK refuses its package, or any package when the refusal is only in the counts", () => {
    const test = (title: string, status: string, message = "private detail") => ({ status, fullName: `live ${title}`, ancestorTitles: ["live"], title, failureMessages: status === "failed" ? [message] : [] })
    const pkg = (name: string, assertionResults: ReadonlyArray<ReturnType<typeof test>>) => ({ name: `/repo/packages/${name}/test/live.test.ts`, assertionResults })
    const night = (opzet: ReadonlyArray<ReturnType<typeof test>>, rova: ReadonlyArray<ReturnType<typeof test>>, reports: ReadonlyArray<Record<string, unknown>> = []) => {
      const results = { testResults: [pkg("opzet", opzet), pkg("rova", rova)], unfinished: [] }
      return { summary: summarise(results, reports, 42, 6).markdown, results }
    }
    const first = night([test("Testdorp", "failed")], [test("Teststad", "failed")])
    const start = maintenanceSnapshot(first.summary, "101", [], 42, 6, first.results)
    assert.deepStrictEqual(start.tasks.map((t) => t.rerun), ["live > Testdorp", "live > Teststad"])
    const reruns = (tonight: ReturnType<typeof night>) =>
      Object.fromEntries(maintenanceSnapshot(tonight.summary, "102", [{ run: "101", text: JSON.stringify(start) }], 42, 6, tonight.results).tasks
        .filter((t) => !t.rechecked).map((t) => [t.package, t.rerun]))
    // Opzet met PDOK's refusal in another test: its carried task is not to be rerun; ROVA's still is.
    const opzetRefused = night([test("Testdorp", "skipped"), test("Testveen", "failed", "SampleShort: refused by PDOK: HTTP 429")], [test("Teststad", "skipped")])
    assert.deepStrictEqual(reruns(opzetRefused), { opzet: null, rova: "live > Teststad" })
    // The refusal is only in the counts: no package can be placed, so none is rerun.
    const inCounts = night([test("Testdorp", "skipped")], [test("Teststad", "skipped")], [{ draws: "0/6", refused: 429 }])
    assert.match(inCounts.summary, /No package is to be rerun/)
    assert.deepStrictEqual(reruns(inCounts), { opzet: null, rova: null })
    // No refusal: both kept.
    assert.deepStrictEqual(reruns(night([test("Testdorp", "skipped")], [test("Teststad", "skipped")])), { opzet: "live > Testdorp", rova: "live > Teststad" })
  })

  it("points docs only at files that exist, for every package the nightly run lists", () => {
    const workflow = readFileSync(new URL("../../../.github/workflows/live.yml", import.meta.url), "utf8")
    const listed = /bun scripts\/live-run\.ts "\$RUNNER_TEMP\/live-results\.json" \d+ \\\n +([a-z0-9 ]+) \\\n/.exec(workflow)?.[1]?.split(" ") ?? []
    assert.isAbove(listed.length, 10)
    for (const pkg of listed) {
      const docs = maintenanceSnapshot(`# Live check: FAILED\n\n## Failed\n\n- ${pkg}: live: Testdorp\n`, "101").tasks[0]?.docs
      for (const path of [docs?.readme, docs?.verification]) assert.isTrue(existsSync(new URL(`../../../${path ?? "?"}`, import.meta.url)), `${pkg}: ${path}`)
    }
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

describe("live maintenance tasks an earlier run already settled", () => {
  const weekly = "live: Amsterdam weekly survey"
  type Outcome = "passed" | "failed" | "skipped" | "due"
  const file = (pkg: string, tests: Record<string, Outcome>) => ({
    name: `/repo/packages/${pkg}/test/live.test.ts`,
    assertionResults: Object.entries(tests).map(([fullName, s]) => ({
      status: s === "due" ? "failed" : s,
      fullName,
      failureMessages: s === "failed" ? ["private detail"] : s === "due" ? ["AssertionError: due: private detail"] : []
    }))
  })
  /** A night: the weekly survey's outcome, Opzet's, and whether ROVA finished. */
  const night = (survey: Outcome, { opzet = "passed", rova = true }: { readonly opzet?: Outcome; readonly rova?: boolean } = {}) => {
    const results = {
      testResults: [file("amsterdam", { "live: Amsterdam": "passed", [weekly]: survey }), file("opzet", { "live: Testdorp": opzet }), ...(rova ? [file("rova", { "live: Teststad": "passed" })] : [])],
      unfinished: rova ? [] : ["rova"],
      packages: ["amsterdam", "opzet", "rova"]
    }
    return { summary: summarise(results, [], 42, 6).markdown, results }
  }
  type Step = {
    readonly run: number
    readonly night?: ReturnType<typeof night>
    /** Kept no snapshot. */
    readonly absent?: true
    /** Wrote no summary (cancelled). */
    readonly noSummary?: true
    /** Could not list the earlier runs. */
    readonly unlisted?: true
    /** Earlier runs whose snapshot this run could not download. */
    readonly missing?: ReadonlyArray<number>
  }
  /** Runs the steps in order, each reading the last 7 runs as the workflow does; each run's snapshot. */
  const replay = (steps: ReadonlyArray<Step>) => {
    let kept: Array<PriorRun> = []
    const out = new Map<number, ReturnType<typeof maintenanceSnapshot>>()
    for (const step of steps) {
      const run = String(step.run)
      if (step.absent === true) {
        kept = [{ run, text: undefined, absent: true }, ...kept]
        continue
      }
      const history = step.unlisted === true ? undefined : kept.slice(0, 7).map((e) => (step.missing?.includes(Number(e.run)) === true ? { run: e.run, text: undefined } : e))
      const snapshot = step.noSummary === true
        ? maintenanceSnapshot("", run, history, 42, 6)
        : maintenanceSnapshot(step.night?.summary ?? "", run, history, 42, 6, step.night?.results)
      out.set(step.run, snapshot)
      kept = [{ run, text: JSON.stringify(snapshot) }, ...kept]
    }
    return out
  }
  const open = (snapshot: ReturnType<typeof maintenanceSnapshot> | undefined) =>
    (snapshot?.tasks ?? []).map((t) => `${t.id} first ${t.firstRun} ${t.rechecked ? "rechecked" : "not rechecked"} last ${t.lastRechecked}`)
  const survey = (first: number, rechecked: boolean, last: number, verdict = "Failing") =>
    `${verdict} | amsterdam: ${weekly} first ${first} ${rechecked ? "rechecked" : "not rechecked"} last ${last}`

  it("1: a task the run knew and no longer lists stays closed, and the gap is still reported", () => {
    for (const opzet of ["passed", "failed"] as const) {
      const runs = replay([{ run: 100, night: night("failed") }, { run: 101, absent: true }, { run: 102, night: night("passed", { opzet }) }, { run: 103, night: night("skipped") }])
      assert.deepStrictEqual(open(runs.get(103)), [], opzet)
      assert.deepStrictEqual(runs.get(103)?.previous.problems, [{ run: "101", problem: "absent" }], opzet)
      assert.strictEqual(runs.get(103)?.status, "incomplete", opzet)
    }
    // Run 101 carried the task from 100 and was missing at 102, which read 100 and passed it: settled, though 101 now reads.
    const carried = replay([
      { run: 100, night: night("failed") },
      { run: 101, night: night("skipped") },
      { run: 102, night: night("passed"), missing: [101] },
      { run: 103, night: night("skipped") }
    ])
    assert.deepStrictEqual(open(carried.get(103)), [])
  })

  it("2: a new failure after a known pass gets a new first run", () => {
    const runs = replay([{ run: 100, night: night("failed") }, { run: 101, absent: true }, { run: 102, night: night("passed") }, { run: 103, night: night("failed") }])
    assert.deepStrictEqual(open(runs.get(103)), [survey(103, true, 103)])
  })

  it("3: a replaced verdict does not return", () => {
    const runs = replay([{ run: 100, night: night("failed") }, { run: 101, absent: true }, { run: 102, night: night("due") }, { run: 103, night: night("skipped") }])
    assert.deepStrictEqual(open(runs.get(103)), [survey(102, false, 102, "Due")])
  })

  it("4: a task a run lists as not rechecked is never dropped by reading it, to the end of the window", () => {
    // L1: run 101 kept no snapshot; 102 skips the survey and ROVA does not finish. Kept through 109, after 100 and 101 left the window.
    const steps: Array<Step> = [{ run: 100, night: night("failed") }, { run: 101, absent: true }, { run: 102, night: night("skipped", { rova: false }) }]
    for (let run = 103; run <= 109; run++) steps.push({ run, night: night("skipped") })
    const runs = replay(steps)
    for (let run = 103; run <= 109; run++) {
      assert.deepStrictEqual(open(runs.get(run)), [survey(100, false, 100)], String(run))
      assert.strictEqual(runs.get(run)?.status, "incomplete", String(run))
    }
    // L2: run 101 ran (it skipped the survey too), but its snapshot was missing at 102 and at 103.
    const l2 = replay([
      { run: 100, night: night("failed") },
      { run: 101, night: night("skipped") },
      { run: 102, night: night("skipped", { rova: false }), missing: [101] },
      { run: 103, night: night("skipped"), missing: [101] }
    ])
    assert.deepStrictEqual(open(l2.get(103)), [survey(100, false, 100)])
  })

  it("5: a task the run could not know is kept", () => {
    // Opened at 101, whose snapshot 102 could not download; readable at 103. L3: ROVA also did not finish at 102.
    for (const rova of [true, false]) {
      const runs = replay([
        { run: 100, night: night("passed") },
        { run: 101, night: night("failed") },
        { run: 102, night: night("skipped", { rova }), missing: [101] },
        { run: 103, night: night("skipped") }
      ])
      assert.deepStrictEqual(open(runs.get(103)), [survey(101, false, 101)], String(rova))
      assert.strictEqual(runs.get(103)?.status, "incomplete", String(rova))
    }
  })

  it("6: a run that could not list the earlier runs closes nothing earlier", () => {
    // L4: ROVA also did not finish at 102.
    for (const rova of [true, false]) {
      const runs = replay([{ run: 100, night: night("failed") }, { run: 102, night: night("skipped", { rova }), unlisted: true }, { run: 103, night: night("skipped") }])
      assert.deepStrictEqual(open(runs.get(103)), [survey(100, false, 100)], String(rova))
      assert.strictEqual(runs.get(103)?.status, "incomplete", String(rova))
    }
  })

  it("7: a run without a summary closes nothing", () => {
    const runs = replay([{ run: 100, night: night("failed") }, { run: 101, absent: true }, { run: 102, noSummary: true }, { run: 103, night: night("skipped") }])
    assert.deepStrictEqual(open(runs.get(102)), [survey(100, false, 100)])
    assert.deepStrictEqual(open(runs.get(103)), [survey(100, false, 100)])
  })

  it("8: an old snapshot without previous does not hide older tasks", () => {
    const history = [
      { run: "102", text: legacy("102", "incomplete", []) },
      { run: "100", text: legacy("100", "failed", [{ id: `Failing | amsterdam: ${weekly}`, firstRun: "100" }]) }
    ]
    const tonight = night("skipped")
    assert.deepStrictEqual(open(maintenanceSnapshot(tonight.summary, "103", history, 42, 6, tonight.results)), [survey(100, false, 100)])
  })

  it("9: the gap stays incomplete until it leaves the 7-run window, then ends", () => {
    const steps: Array<Step> = [{ run: 100, night: night("passed") }, { run: 101, absent: true }]
    for (let run = 102; run <= 109; run++) steps.push({ run, night: night("passed") })
    const runs = replay(steps)
    for (let run = 102; run <= 108; run++) assert.strictEqual(runs.get(run)?.status, "incomplete", String(run))
    assert.strictEqual(runs.get(109)?.status, "passed")
  })

  it("10: a task judged again keeps its first run across the gap", () => {
    const runs = replay([{ run: 99, night: night("failed") }, { run: 100, absent: true }, { run: 101, night: night("failed") }, { run: 102, night: night("failed") }, { run: 103, night: night("failed") }])
    assert.deepStrictEqual(open(runs.get(103)), [survey(99, true, 103)])
  })

  /** A snapshot as main's writer made it, before carry-over: only the checks the run judged, no `previous`. */
  const old = (run: number, tonight: ReturnType<typeof night>): PriorRun => {
    const status = tonight.summary.startsWith("# Live check: passed\n") ? "passed" : tonight.summary.startsWith("# Live check: FAILED\n") ? "failed" : "incomplete"
    const tasks = maintenanceSnapshot(tonight.summary, String(run), [], 42, 6, tonight.results).tasks
      .map(({ id, firstRun, verdict, package: pkg, check }) => ({ id, firstRun, verdict, package: pkg, check }))
    return { run: String(run), text: JSON.stringify({ version: 1, run: String(run), status: tasks.length === 0 && status === "failed" ? "incomplete" : status, seed: 42, samples: 6, tasks }) }
  }

  it.each([["failed on Opzet", "failed"], ["passed everything", "passed"]] as const)("reads past every snapshot from before carry-over, whatever its status: none knew every open task (old 102 %s)", (_, opzet) => {
    const history = [old(102, night("skipped", { opzet })), old(101, night("failed"))]
    const tonight = night("skipped")
    const snapshot = maintenanceSnapshot(tonight.summary, "103", history, 42, 6, tonight.results)
    assert.deepStrictEqual(open(snapshot), [survey(101, false, 101)])
    assert.strictEqual(snapshot.status, "incomplete")
  })

  it("ends the first nights after the switch in passed once every open check passed", () => {
    const history = [old(102, night("skipped")), old(101, night("skipped", { opzet: "failed" })), old(100, night("passed"))]
    for (const tonight of [night("passed"), night("skipped")]) {
      const snapshot = maintenanceSnapshot(tonight.summary, "103", history, 42, 6, tonight.results)
      assert.deepStrictEqual(snapshot.previous, { run: "102", complete: true, problems: [] })
      assert.strictEqual(snapshot.status, "passed")
      const next = maintenanceSnapshot(tonight.summary, "104", [{ run: "103", text: JSON.stringify(snapshot) }, ...history], 42, 6, tonight.results)
      assert.strictEqual(next.status, "passed")
    }
  })

  it("11: a known run that later fails to download does not revive what it closed", () => {
    const runs = replay([
      { run: 99, night: night("failed") },
      { run: 100, night: night("passed") },
      { run: 101, absent: true },
      { run: 102, night: night("passed") },
      { run: 103, night: night("skipped"), missing: [100] }
    ])
    assert.deepStrictEqual(open(runs.get(103)), [])
    assert.strictEqual(runs.get(103)?.status, "incomplete")
  })
})

describe("live maintenance tasks: the draw a rerun needs", () => {
  /** A night on which opzet's live tests did not finish, so its earlier tasks are carried, not rechecked. */
  const unfinished = { testResults: [], unfinished: ["opzet"], packages: ["opzet"] }
  const night = (seed: number) => summarise(unfinished, [], seed, 6).markdown
  const task = (check: string, rechecked: boolean, lastRechecked: string) => ({
    id: `Failing | opzet: ${check}`, firstRun: "100", verdict: "Failing", package: "opzet", check, rechecked, lastRechecked, rerun: check
  })

  it("keeps the seed and samples of the run that last judged a carried task, never tonight's", () => {
    const first = maintenanceSnapshot(failed, "101", [], 42, 6, results("failed", ""))
    assert.strictEqual(first.tasks[0]?.seed, 42)
    const second = maintenanceSnapshot(night(77), "102", [{ run: "101", text: JSON.stringify(first) }], 77, 6, unfinished)
    const carried = second.tasks.find((t) => t.check === "live: Testdorp")
    assert.strictEqual(second.seed, 77)
    assert.isFalse(carried?.rechecked)
    assert.strictEqual(carried?.rerun, "live: Testdorp")
    assert.strictEqual(carried?.seed, 42)
    assert.strictEqual(carried?.samples, 6)
    // And on through a further night: still run 101's draw.
    const third = maintenanceSnapshot(night(88), "103", [{ run: "102", text: JSON.stringify(second) }], 88, 6, unfinished)
    assert.strictEqual(third.tasks.find((t) => t.check === "live: Testdorp")?.seed, 42)
  })

  it("takes a snapshot's own seed only for the tasks it judged, from one written before tasks kept theirs", () => {
    const older = JSON.stringify({
      version: 1, run: "101", status: "failed", seed: 5, samples: 6, previous: { run: "100", complete: true, problems: [] },
      tasks: [task("live: Testdorp", false, "100"), task("live: Teststad", true, "101")]
    })
    const carried = maintenanceSnapshot(night(77), "102", [{ run: "101", text: older }], 77, 6, unfinished).tasks
    const dorp = carried.find((t) => t.check === "live: Testdorp")
    assert.isUndefined(dorp?.seed)
    assert.isUndefined(dorp?.samples)
    assert.include(carried.find((t) => t.check === "live: Teststad") ?? {}, { seed: 5, samples: 6 })
  })

  it("reads a snapshot whose task draw is no positive whole number as unreadable", () => {
    const bad = JSON.stringify({
      version: 1, run: "101", status: "failed", previous: { run: "100", complete: true, problems: [] },
      tasks: [{ ...task("live: Testdorp", true, "101"), seed: 0 }]
    })
    assert.deepStrictEqual(maintenanceSnapshot(night(77), "102", [{ run: "101", text: bad }], 77, 6, unfinished).previous.problems, [{ run: "101", problem: "unreadable" }])
  })
})

describe("live maintenance tasks, for any night that judged none of them", () => {
  const PACKAGES = ["opzet", "rd4", "ximmio"] as const
  type Pkg = typeof PACKAGES[number]
  const checks = Schema.Array(Schema.Literals(["a", "b", "c", "d"]))
  /**
   * How a package's live tests went tonight, nothing failing: all passed, the checks renamed (the old names gone),
   * all skipped, the file failed to load, stopped before it finished (with no results, or after another check passed),
   * or no results for it at all.
   */
  const outcome = Schema.Literals(["passedAll", "renamed", "skippedAll", "loadFailed", "unfinished", "unfinishedPartial", "missingResults"])
  const name = (check: string) => `live: Testdorp check ${check}`
  const file = (pkg: Pkg, tests: ReadonlyArray<readonly [string, string]>, status?: string) => ({
    name: `/repo/packages/${pkg}/test/live.test.ts`,
    ...(status === undefined ? {} : { status }),
    assertionResults: tests.map(([fullName, s]) => ({ status: s, fullName, failureMessages: s === "failed" ? ["private detail"] : [] }))
  })

  it.prop(
    "a task drops out only when its package ran and its test passed or is gone; otherwise it stays, not rechecked, with its first run",
    {
      opzet: checks, rd4: checks, ximmio: checks,
      tonight: Schema.Struct({ opzet: outcome, rd4: outcome, ximmio: outcome }),
      written: Schema.Boolean,
      withResults: Schema.Boolean
    },
    ({ tonight, withResults, written, ...open }) => {
      const before = (pkg: Pkg) => [...new Set(open[pkg])].map(name)
      // Run 100 failed these checks; its snapshot is complete (no earlier runs).
      const failing = { testResults: PACKAGES.filter((pkg) => before(pkg).length > 0).map((pkg) => file(pkg, before(pkg).map((n) => [n, "failed"] as const))) }
      const prior = maintenanceSnapshot(summarise(failing, [], 42, 6).markdown, "100", [], 42, 6, failing)
      const ids = prior.tasks.map((t) => t.id)
      assert.strictEqual(ids.length, PACKAGES.flatMap(before).length, "run 100 opened a task per failed check")
      // Every check a package has, as tonight ran them (or one new name when renamed), never failing.
      const tests = [name("a"), name("b"), name("c"), name("d")]
      const files = PACKAGES.flatMap((pkg) => {
        switch (tonight[pkg]) {
          case "passedAll": return [file(pkg, tests.map((n) => [n, "passed"] as const))]
          case "renamed": return [file(pkg, [["live: Testdorp another check", "passed"]])]
          case "skippedAll": return [file(pkg, tests.map((n) => [n, "skipped"] as const))]
          case "loadFailed": return [file(pkg, [], "failed")]
          // Stopped at the time limit after another check passed: the file loaded, but the open checks never ran.
          case "unfinishedPartial": return [file(pkg, [["live: Testdorp another check", "passed"]])]
          case "unfinished":
          case "missingResults": return []
        }
      })
      const results = { testResults: files, unfinished: PACKAGES.filter((pkg) => tonight[pkg] === "unfinished" || tonight[pkg] === "unfinishedPartial") }
      const summary = written ? summarise(results, [], 42, 6).markdown : "# Live check: FAILED (no summary was written)\n"
      const snapshot = maintenanceSnapshot(summary, "101", [{ run: "100", text: JSON.stringify(prior) }], 42, 6, withResults ? results : undefined)
      for (const id of ids) {
        const pkg = PACKAGES.find((p) => id.startsWith(`Failing | ${p}: `))
        assert.isDefined(pkg, id)
        const settled = written && withResults && (tonight[pkg] === "passedAll" || tonight[pkg] === "renamed")
        const task = snapshot.tasks.find((t) => t.id === id)
        const why = JSON.stringify({ id, tonight: tonight[pkg], written, withResults })
        if (settled) assert.isUndefined(task, why)
        else {
          assert.isDefined(task, why)
          assert.isFalse(task.rechecked, why)
          assert.strictEqual(task.firstRun, "100", why)
          assert.strictEqual(task.lastRechecked, "100", why)
        }
      }
    }
  )
})
