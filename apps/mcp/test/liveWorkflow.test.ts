/**
 * The nightly live check (`.github/workflows/live.yml`): the step that runs BurgerPortaal's live test must pass it
 * the `BURGERPORTAAL_API_KEY` secret, or
 * every collector of that platform is withdrawn and the test proves nothing; and the step that runs Montferland's the
 * `MONTFERLAND_API_KEY` secret, or its second oracle (the Montferland app's next few collections) cannot be asked.
 */
import { assert, describe, it } from "@effect/vitest"
import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { fileURLToPath } from "node:url"
import { isLiveTest } from "../../../scripts/live-summary.ts"

/**
 * The environment the step scripts run in: this process's, without GitHub's own run variables (`GITHUB_*`, `RUNNER_*`).
 * On a CI job those name the job's run and attempt (a re-run's is 2), which the scripts read; each test sets its own.
 */
const hostEnv: Record<string, string | undefined> = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith("GITHUB_") && !key.startsWith("RUNNER_"))
)

const workflow = readFileSync(new URL("../../../.github/workflows/live.yml", import.meta.url), "utf8")
/** The workflow's steps, each from its `- ` line to the next. */
const steps = workflow.split(/\n(?=      - )/)

/** A string literal in any of TypeScript's three quotes (a template's `${…}` stays in its text). */
const LITERAL = String.raw`(?<q>["'\x60])((?:\\.|(?!\k<q>)[^\\])*)\k<q>`

/**
 * What is wrong with a live.test.ts file's top-level titles, read from its source: a describe gated on the live
 * switch (KLIKO_LIVE, LIVE or WEEKLY), directly or through a constant, and its gate over any number of lines, must
 * be named "live" or "live: …"; any other top-level describe or test must not be; and the file needs a live one.
 */
const namingProblems = (source: string): ReadonlyArray<string> => {
  const named = (title: string) => isLiveTest({ fullName: title, ancestorTitles: [title] })
  const liveGate = (cond: string) => /KLIKO_LIVE\b|\bLIVE\b|\bWEEKLY\b/.test(cond)
  const gates = new Map(Array.from(source.matchAll(/^(?:export )?const (\w+) = describe\.(?:skipIf|runIf)\(([\s\S]*?)\)\s*$/gm), (m) => [m[1] ?? "", m[2] ?? ""]))
  const live: Array<string> = []
  const offline: Array<string> = []
  for (const m of source.matchAll(new RegExp(String.raw`^describe\.(?:skipIf|runIf)\(([\s\S]*?)\)\(\s*${LITERAL}`, "gm"))) {
    ;(liveGate(m[1] ?? "") ? live : offline).push(m[3] ?? "")
  }
  for (const m of source.matchAll(new RegExp(String.raw`^(\w+)\(\s*${LITERAL}`, "gm"))) {
    const name = m[1] ?? ""
    const gate = gates.get(name)
    if (gate !== undefined) (liveGate(gate) ? live : offline).push(m[3] ?? "")
    else if (name === "describe" || name === "it" || name === "test") offline.push(m[3] ?? "")
  }
  for (const m of source.matchAll(new RegExp(String.raw`^(?:describe|it|test)\.(?!skipIf|runIf)\w+(?:\.\w+)*\(\s*${LITERAL}`, "gm"))) offline.push(m[2] ?? "")
  return [
    ...(live.length === 0 ? ["no top-level describe gated on the live switch"] : []),
    ...live.filter((title) => !named(title)).map((title) => `the live describe "${title}" is not named "live" or "live: …"`),
    ...offline.filter(named).map((title) => `the offline "${title}" is named like a live describe`)
  ]
}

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

  it("names each package's live describes \"live\" or \"live: …\", and its offline ones otherwise", () => {
    // The summary counts a package as proven only by tests under a top-level describe so named (`isLiveTest`):
    // a live describe named otherwise would make the night incomplete, an offline one so named would prove nothing.
    const packages = new URL("../../../packages/", import.meta.url)
    const files = readdirSync(packages).filter((pkg) => existsSync(new URL(`${pkg}/test/live.test.ts`, packages)))
    assert.isAbove(files.length, 0)
    for (const pkg of files) assert.deepStrictEqual(namingProblems(readFileSync(new URL(`${pkg}/test/live.test.ts`, packages), "utf8")), [], pkg)
  })

  it.each([
    ["an offline describe titled like a live one, in backticks", "describe(`live: oracle rules`, () => {})"],
    ["an offline describe titled like a live one, in single quotes", "describe('live', () => {})"],
    ["a live describe named otherwise, its gate over two lines", "describe.skipIf(\n  process.env[\"KLIKO_LIVE\"] !== \"1\"\n)(\n  'every served municipality', () => {})"],
    ["a live describe named otherwise, its gate in a constant", "const whenLive = describe.skipIf(!LIVE)\nwhenLive(`every served municipality`, () => {})"],
    ["no live describe at all", "describe(\"guardUndated\", () => {})"]
  ])("the naming check catches %s", (_, source) => {
    // Beside a correct live describe, so the case at hand is the only problem.
    const correct = "describe.skipIf(!LIVE)(\"live: every served municipality\", () => {})\n"
    assert.deepStrictEqual(namingProblems(correct), [])
    assert.lengthOf(namingProblems(source.startsWith("describe(\"guardUndated") ? source : `${correct}${source}`), 1)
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

/** A step's shell script, as the runner gets it: the lines under its `run: |`, unindented. */
const script = (name: string) => {
  const step = steps.find((s) => s.startsWith(`      - name: ${name}\n`)) ?? ""
  const lines = step.split("\n")
  const start = lines.findIndex((line) => line === "        run: |")
  assert.isAbove(start, 0, `the step "${name}" has a run block`)
  return lines.slice(start + 1).map((line) => line.slice(10)).join("\n")
}

describe("live.yml: the live-check issue", () => {
  /** Runs the issue step with `gh` stubbed (issue 130 open, unless `open` is false); what it asked `gh` to do. */
  const issueStep = (summary: string | undefined, open = true, setup?: (folder: string) => void) => {
    const folder = mkdtempSync(join(tmpdir(), "live-issue-test-"))
    try {
      // The open issue's body, as `gh issue view` gives it (the step saves it as before.md).
      writeFileSync(join(folder, "issue.md"), "# Live check: FAILED\n\n## Failed\n\n- opzet: live: Testdorp\n")
      writeFileSync(
        join(folder, "gh"),
        `#!/bin/sh\necho "$*" >> '${join(folder, "gh.log")}'\ncase "$1 $2" in "issue list") ${open ? "echo 130" : ":"};; "issue view") cat '${join(folder, "issue.md")}';; esac\nexit 0\n`
      )
      chmodSync(join(folder, "gh"), 0o755)
      if (summary !== undefined) writeFileSync(join(folder, "summary.md"), summary)
      setup?.(folder)
      writeFileSync(join(folder, "step.sh"), script("Open, update or close the live-check issue"))
      execFileSync("bash", ["-e", join(folder, "step.sh")], {
        cwd: fileURLToPath(new URL("../../../", import.meta.url)),
        stdio: "ignore",
        env: {
          ...hostEnv,
          PATH: `${folder}${delimiter}${process.env["PATH"] ?? ""}`,
          RUNNER_TEMP: folder,
          RUN_URL: "https://example.invalid/run",
          KLIKO_LIVE_PREVIOUS: join(folder, "previous"),
          GITHUB_RUN_ID: "102"
        }
      })
      const body = existsSync(join(folder, "body.md")) ? readFileSync(join(folder, "body.md"), "utf8") : ""
      return Object.assign(readFileSync(join(folder, "gh.log"), "utf8").split("\n").filter(Boolean), { body })
    } finally {
      rmSync(folder, { recursive: true })
    }
  }

  it.each([undefined, ""])("keeps the issue's last failures when the run wrote no summary (%j)", (summary) => {
    const asked = issueStep(summary)
    assert.isFalse(asked.some((line) => line.startsWith("issue edit") || line.startsWith("issue close")), "the body and its tasks stay")
    assert.isTrue(asked.some((line) => line.startsWith("issue comment 130 --body This run wrote no summary")))
  }, 30_000)

  it.each([undefined, ""])("opens an issue when none is open and the run wrote no summary (%j)", (summary) => {
    const asked = issueStep(summary, false)
    assert.isTrue(asked.some((line) => line.startsWith("issue create --title Live check failing --label live-check --body-file")))
    assert.match(asked.body, /^# Live check: FAILED \(no summary was written\)\n/)
    assert.isFalse(asked.some((line) => line.startsWith("issue comment") || line.startsWith("issue close")))
  }, 30_000)

  it("replaces the body with a new summary's failures", () => {
    const asked = issueStep("# Live check: FAILED\n\n## Failed\n\n- rova: live: Testdorp\n")
    assert.isTrue(asked.some((line) => line.startsWith("issue edit 130 --body-file")))
    assert.isFalse(asked.some((line) => line.startsWith("issue close")))
  }, 30_000)

  it("keeps the issue open, the run green, when a passing run skipped a check an open task names", () => {
    // Monday's weekly check failed (run 101); tonight it was skipped and everything else passed.
    const setup = (skipped: boolean) => (folder: string) => {
      execFileSync("mkdir", ["-p", join(folder, "previous", "101")])
      writeFileSync(join(folder, "previous", "runs"), "101\n")
      writeFileSync(join(folder, "previous", "101", "live-tasks.json"), JSON.stringify({
        version: 1, run: "101", status: "failed",
        tasks: [{ id: "Failing | amsterdam: live: weekly survey", firstRun: "101", verdict: "Failing", package: "amsterdam", check: "live: weekly survey" }]
      }))
      writeFileSync(join(folder, "live-results.json"), JSON.stringify({
        testResults: [{ name: "/x/packages/amsterdam/test/live.test.ts", assertionResults: [{ fullName: "live: Testdorp", status: "passed" }, { fullName: "live: weekly survey", status: skipped ? "skipped" : "passed" }] }]
      }))
    }
    const kept = issueStep("# Live check: passed\n", true, setup(true))
    assert.isFalse(kept.some((line) => line.startsWith("issue close")), "a skipped check is no recovery")
    assert.isTrue(kept.some((line) => line.startsWith("issue edit 130 --body-file")))
    assert.include(kept.body, "| 101 | Failing | amsterdam: live: weekly survey | no, last in 101 |")
    assert.isTrue(kept.some((line) => line.startsWith("issue comment 130 --body This run passed, but did not recheck every open task")), kept.join("\n"))
    // Once the check passes, the issue closes.
    assert.isTrue(issueStep("# Live check: passed\n", true, setup(false)).some((line) => line.startsWith("issue close 130")))
  }, 30_000)

  /** No earlier run listed: nothing earlier is open. */
  const noEarlier = (folder: string) => {
    execFileSync("mkdir", ["-p", join(folder, "previous")])
    writeFileSync(join(folder, "previous", "runs"), "")
  }

  it("keeps the issue open on a passing night whose earlier snapshots could not be listed, and on one whose table overflows", () => {
    assert.isFalse(issueStep("# Live check: passed\n").some((line) => line.startsWith("issue close")), "unlisted: the earlier tasks are unknown")
    // Over 65,000 characters the table is left out, but the snapshot still holds the skipped task: no close.
    const long = `# Live check: passed\n\n${"x".repeat(65_100)}\n`
    const asked = issueStep(long, true, (folder) => {
      execFileSync("mkdir", ["-p", join(folder, "previous", "101")])
      writeFileSync(join(folder, "previous", "runs"), "101\n")
      writeFileSync(join(folder, "previous", "101", "live-tasks.json"), JSON.stringify({
        version: 1, run: "101", status: "failed",
        tasks: [{ id: "Failing | amsterdam: live: weekly survey", firstRun: "101", verdict: "Failing", package: "amsterdam", check: "live: weekly survey" }]
      }))
      writeFileSync(join(folder, "live-results.json"), JSON.stringify({
        testResults: [{ name: "/x/packages/amsterdam/test/live.test.ts", assertionResults: [{ fullName: "live: Testdorp", status: "passed" }, { fullName: "live: weekly survey", status: "skipped" }] }]
      }))
    })
    assert.notInclude(asked.body, "## Maintenance tasks", "the table overflowed")
    assert.isFalse(asked.some((line) => line.startsWith("issue close")))
  }, 30_000)

  it("comments when a failing run's failures changed, and not when they did not", () => {
    assert.isTrue(issueStep("# Live check: FAILED\n\n## Failed\n\n- rova: live: Testdorp\n", true, noEarlier).some((line) => line.startsWith("issue comment 130 --body The failures changed: https://example.invalid/run")))
    assert.isFalse(issueStep("# Live check: FAILED\n\n## Failed\n\n- opzet: live: Testdorp\n", true, noEarlier).some((line) => line.startsWith("issue comment")))
  }, 30_000)

  it("closes the issue only on a passing summary", () => {
    assert.isTrue(issueStep("# Live check: passed\n", true, noEarlier).some((line) => line.startsWith("issue close 130")))
    assert.isFalse(issueStep("# Live check: FAILED (incomplete)\n").some((line) => line.startsWith("issue close")))
  }, 30_000)
})

describe("live.yml: the maintenance snapshot carries over what a run did not judge", () => {
  const fetchStep = "Fetch the last nights' counts (baseline) and maintenance snapshots"
  /** A step's `env:` values, with `${{ runner.temp }}` as `folder`. */
  const stepEnv = (name: string, folder: string): Record<string, string> => {
    const step = steps.find((s) => s.startsWith(`      - name: ${name}\n`)) ?? ""
    const block = step.split("\n        env:\n")[1]?.split(/\n {8}\S/)[0] ?? ""
    return Object.fromEntries(Array.from(block.matchAll(/^ {10}(\w+): (.*)$/gm), (m) => [m[1] ?? "", (m[2] ?? "").replaceAll("${{ runner.temp }}", folder)]))
  }

  it("fetches the earlier snapshots on every run, cancelled or failed included, and gives both readers the same folder", () => {
    const step = steps.find((s) => s.startsWith(`      - name: ${fetchStep}\n`)) ?? ""
    // Every run but a skipped one (which judges nothing and is passed over: "one full live check a day" below).
    assert.match(step, /\n {8}if: always\(\) && steps\.once\.outputs\.skip != 'true'\n/, "a cancelled run judges nothing and must still carry every task over")
    const folder = "/runner"
    const tasksJson = stepEnv("Export the maintenance snapshot", folder)["KLIKO_LIVE_PREVIOUS"]
    assert.strictEqual(tasksJson, "/runner/previous")
    assert.strictEqual(stepEnv("Open, update or close the live-check issue", folder)["KLIKO_LIVE_PREVIOUS"], tasksJson, "the issue's table and the artifact read the same snapshots")
    assert.notMatch(workflow, /permissions:[\s\S]*?actions: write/)
  })

  it("carries every task over from the last readable snapshot when the run wrote no summary", () => {
    const folder = mkdtempSync(join(tmpdir(), "live-tasks-test-"))
    try {
      // 300: no artifact (a runner lost); 200: written by a cancelled run before carry-over (no tasks, not "none");
      // 100: a failed run's.
      const artifacts = join(folder, "artifacts")
      const put = (run: string, snapshot: unknown) => {
        execFileSync("mkdir", ["-p", join(artifacts, run)])
        writeFileSync(join(artifacts, run, "live-tasks.json"), JSON.stringify(snapshot))
      }
      put("200", { version: 1, run: "200", status: "incomplete", tasks: [] })
      put("100", {
        version: 1, run: "100", status: "failed", seed: 1, samples: 6,
        tasks: [{ id: "Failing | opzet: live: Testdorp", firstRun: "90", verdict: "Failing", package: "opzet", check: "live: Testdorp" }]
      })
      writeFileSync(
        join(folder, "gh"),
        `#!/bin/sh\ncase "$1 $2" in\n"issue list") case "$ISSUE_MODE" in fail) exit 1;; none) :;; *) echo 130;; esac;;\n"run list") printf '300\\n200\\n100\\n';;\n"api repos/test/kliko/actions/runs/300/artifacts") [ -n "$API_KEPT" ] && echo "$API_KEPT";;\n"run download") [ "$5" = live-tasks ] && [ -f '${artifacts}'/"$3"/live-tasks.json ] || exit 1; mkdir -p "$7"; cp '${artifacts}'/"$3"/live-tasks.json "$7"/;;\nesac\n`
      )
      chmodSync(join(folder, "gh"), 0o755)
      writeFileSync(join(folder, "fetch.sh"), script(fetchStep))
      const cwd = fileURLToPath(new URL("../../../", import.meta.url))
      const env = { ...hostEnv, PATH: `${folder}${delimiter}${process.env["PATH"] ?? ""}`, RUNNER_TEMP: folder, GITHUB_REPOSITORY: "test/kliko" }
      execFileSync("bash", ["-e", join(folder, "fetch.sh")], { cwd, stdio: "ignore", env })
      // The export step's own script, as the runner gets it, with its env; no summary.md was written.
      writeFileSync(join(folder, "export.sh"), script("Export the maintenance snapshot"))
      execFileSync("bash", ["-e", join(folder, "export.sh")], { cwd, stdio: "ignore", env: { ...env, ...stepEnv("Export the maintenance snapshot", folder), GITHUB_RUN_ID: "301" } })
      const snapshot = JSON.parse(readFileSync(join(folder, "live-tasks.json"), "utf8"))
      assert.deepStrictEqual(snapshot.previous, { run: "200", complete: false, problems: [{ run: "300", problem: "missing" }] })
      // GitHub lists no live-tasks artifact for 300 (none kept, or expired): newer than the snapshot read, so a failure
      // it saw may be missing.
      execFileSync("bash", ["-e", join(folder, "fetch.sh")], { cwd, stdio: "ignore", env: { ...env, API_KEPT: "0" } })
      execFileSync("bash", ["-e", join(folder, "export.sh")], { cwd, stdio: "ignore", env: { ...env, ...stepEnv("Export the maintenance snapshot", folder), GITHUB_RUN_ID: "301" } })
      assert.deepStrictEqual(JSON.parse(readFileSync(join(folder, "live-tasks.json"), "utf8")).previous, { run: "200", complete: false, problems: [{ run: "300", problem: "absent" }] })
      assert.strictEqual(snapshot.status, "incomplete")
      assert.strictEqual(snapshot.issue, 130)
      // None open: null. GitHub could not be asked: the key is left out, never read as "none open".
      const issueWhen = (mode: string): unknown => {
        execFileSync("bash", ["-e", join(folder, "export.sh")], { cwd, stdio: "ignore", env: { ...env, ...stepEnv("Export the maintenance snapshot", folder), GITHUB_RUN_ID: "301", ISSUE_MODE: mode } })
        return JSON.parse(readFileSync(join(folder, "live-tasks.json"), "utf8"))
      }
      assert.propertyVal(issueWhen("none"), "issue", null)
      assert.notProperty(issueWhen("fail"), "issue")
      assert.deepStrictEqual(snapshot.tasks, [
        {
          id: "Failing | opzet: live: Testdorp", firstRun: "90", verdict: "Failing", package: "opzet", check: "live: Testdorp", rechecked: false, lastRechecked: "100",
          // Run 100's draw, which a rerun of this check needs; not the snapshot's own (tonight's).
          rerun: null, docs: { readme: "packages/opzet/README.md", verification: "packages/opzet/VERIFICATION.md" }, seed: 1, samples: 6
        }
      ])
    } finally {
      rmSync(folder, { recursive: true })
    }
  }, 30_000)
})

describe("live.yml: a re-run", () => {
  const cwd = fileURLToPath(new URL("../../../", import.meta.url))
  /** Runs a step's script with `gh` and `date` stubbed; the folder it ran in (also when the script failed), for the caller to read and remove. */
  const runStep = (name: string, gh: string, env: Record<string, string>) => {
    const folder = mkdtempSync(join(tmpdir(), "live-rerun-test-"))
    writeFileSync(join(folder, "gh"), `#!/bin/sh\necho "$*" >> '${join(folder, "gh.log")}'\n${gh}\n`)
    // The clock's weekday, as `date -u +%u` and `+%w` print it.
    writeFileSync(join(folder, "date"), "#!/bin/sh\necho \"$CLOCK_DAY\"\n")
    for (const file of ["gh", "date"]) chmodSync(join(folder, file), 0o755)
    writeFileSync(join(folder, "step.sh"), script(name))
    writeFileSync(join(folder, "env"), "")
    try {
      execFileSync("bash", ["-e", join(folder, "step.sh")], {
        cwd,
        stdio: "ignore",
        env: { ...hostEnv, PATH: `${folder}${delimiter}${process.env["PATH"] ?? ""}`, RUNNER_TEMP: folder, GITHUB_ENV: join(folder, "env"), GITHUB_REPOSITORY: "test/kliko", GITHUB_RUN_ID: "400", ...env }
      })
    } catch {
      // A step that stops early (continue-on-error in the workflow): the caller reads what it left.
    }
    return folder
  }

  it("takes the weekday for the weekly checks from the run's creation, the same for every attempt", () => {
    // `gh api …/runs/400 --jq …` prints the creation's weekday (0 Sunday, 1 Monday); "fail" when GitHub gives nothing.
    const weekly = (created: string, clock: string, input = "") => {
      const gh = created === "fail" ? "exit 1" : `case "$1 $2" in "api repos/test/kliko/actions/runs/400") echo ${created};; esac`
      const folder = runStep("Decide the weekly checks", gh, { CLOCK_DAY: clock, WEEKLY_INPUT: input })
      try {
        return readFileSync(join(folder, "env"), "utf8").includes("KLIKO_LIVE_WEEKLY=1")
      } finally {
        rmSync(folder, { recursive: true })
      }
    }
    assert.isTrue(weekly("1", "2"), "a Monday run re-run on Tuesday still runs them")
    assert.isFalse(weekly("2", "1"), "a Tuesday run re-run on Monday does not")
    assert.isTrue(weekly("fail", "1"), "GitHub gives nothing: the clock's Monday")
    assert.isFalse(weekly("fail", "3"))
    assert.isTrue(weekly("3", "3", "true"), "asked for")
    const tests = steps.find((s) => s.startsWith("      - name: Run the live tests (output discarded)\n")) ?? ""
    assert.notInclude(tests, "date -u", "the tests' step no longer reads the clock")
  }, 30_000)

  it("reads its own run's snapshot as missing, so a passing re-run cannot close the issue", () => {
    const gh = `case "$1 $2" in "run list") printf '300\\n200\\n';; "run download") exit 1;; "api repos/test/kliko/actions/runs/300/artifacts"|"api repos/test/kliko/actions/runs/200/artifacts") echo 0;; esac`
    const fetch = "Fetch the last nights' counts (baseline) and maintenance snapshots"
    const first = runStep(fetch, gh, { GITHUB_RUN_ATTEMPT: "1" })
    const again = runStep(fetch, gh, { GITHUB_RUN_ATTEMPT: "2" })
    try {
      assert.deepStrictEqual(readFileSync(join(first, "previous", "runs"), "utf8").split("\n").filter(Boolean), ["300", "200"])
      assert.deepStrictEqual(readFileSync(join(again, "previous", "runs"), "utf8").split("\n").filter(Boolean), ["400", "300", "200"])
      assert.isFalse(existsSync(join(again, "previous", "400", "none")), "never marked as keeping none")
      assert.isFalse(readFileSync(join(again, "gh.log"), "utf8").includes("runs/400/artifacts"))
      // A passing night after it: its own run is missing, so not `passed`.
      writeFileSync(join(again, "summary.md"), "# Live check: passed\n")
      const status = execFileSync("bun", ["scripts/live-summary.ts", "--status", join(again, "summary.md"), ""], { cwd, env: { ...hostEnv, GITHUB_RUN_ID: "400", KLIKO_LIVE_PREVIOUS: join(again, "previous") } }).toString().trim()
      assert.strictEqual(status, "incomplete")
    } finally {
      rmSync(first, { recursive: true })
      rmSync(again, { recursive: true })
    }
    // The earlier runs could not be listed: no list at all (read as unlisted), on a re-run too.
    const failed = runStep(fetch, `case "$1 $2" in "run list") exit 1;; esac`, { GITHUB_RUN_ATTEMPT: "2" })
    const unlisted = !existsSync(join(failed, "previous", "runs"))
    rmSync(failed, { recursive: true })
    assert.isTrue(unlisted, "a failed listing writes no list")
  }, 30_000)
})

describe("live.yml: one full live check a day", () => {
  const decide = "Decide whether a scheduled run asks again"
  const fetch = "Fetch the last nights' counts (baseline) and maintenance snapshots"

  /**
   * Runs a step's script with `gh` stubbed: `gh api <path> --jq <filter>` applies the workflow's own filter with jq to
   * the fixture named after the path (`fixtures`), and fails when there is none, as an unreachable GitHub would;
   * `gh run list` prints `list`; `gh run download` fails. Returns the step's outputs, its summary and what it asked.
   */
  const run = (name: string, fixtures: Record<string, unknown>, env: Record<string, string> = {}, list: ReadonlyArray<string> = [], stub: Record<string, string> = {}) => {
    const folder = mkdtempSync(join(tmpdir(), "live-once-test-"))
    try {
      const keyOf = (path: string) => path.replace(/[^A-Za-z0-9]/g, "_")
      for (const [path, body] of Object.entries(fixtures)) writeFileSync(join(folder, `${keyOf(path)}.json`), JSON.stringify(body))
      writeFileSync(join(folder, "runlist"), list.join("\n"))
      writeFileSync(
        join(folder, "gh"),
        `#!/bin/sh\necho "$*" >> '${join(folder, "gh.log")}'\nif [ "$1" = api ]; then key=$(printf '%s' "$2" | sed 's/[^A-Za-z0-9]/_/g'); [ -f '${folder}'/"$key".json ] || exit 1; exec jq -r "$4" '${folder}'/"$key".json; fi\ncase "$1 $2" in "run list") cat '${join(folder, "runlist")}';; "run download") exit 1;; esac\n`
      )
      for (const [file, body] of Object.entries(stub)) writeFileSync(join(folder, file), body)
      for (const file of ["gh", ...Object.keys(stub)]) chmodSync(join(folder, file), 0o755)
      writeFileSync(join(folder, "step.sh"), script(name))
      for (const file of ["out", "summary", "env"]) writeFileSync(join(folder, file), "")
      // In its own folder: a step that writes to a relative path never leaves it.
      execFileSync("bash", ["-e", join(folder, "step.sh")], {
        cwd: folder,
        stdio: "ignore",
        env: {
          ...process.env,
          PATH: `${folder}${delimiter}${process.env["PATH"] ?? ""}`,
          RUNNER_TEMP: folder,
          GITHUB_OUTPUT: join(folder, "out"),
          GITHUB_STEP_SUMMARY: join(folder, "summary"),
          GITHUB_ENV: join(folder, "env"),
          GITHUB_REPOSITORY: "test/kliko",
          GITHUB_RUN_ID: "500",
          ...env
        }
      })
      const read = (file: string) => existsSync(join(folder, file)) ? readFileSync(join(folder, file), "utf8") : ""
      return { out: read("out"), summary: read("summary"), asked: read("gh.log"), completed: existsSync(join(folder, "live-completed")), runs: read("previous/runs").split("\n").filter(Boolean) }
    } finally {
      rmSync(folder, { recursive: true })
    }
  }

  const self = { "repos/test/kliko/actions/runs/500": { id: 500, created_at: "2027-01-19T10:04:00Z" } }
  const runsPath = "repos/test/kliko/actions/workflows/live.yml/runs?branch=main&status=completed&per_page=50"
  const artifacts = (id: number, ...names: ReadonlyArray<string | { readonly name: string; readonly expired: boolean }>) => ({
    [`repos/test/kliko/actions/runs/${id}/artifacts`]: { artifacts: names.map((n) => typeof n === "string" ? { name: n, expired: false } : n) }
  })
  /** The 03:17 run of the same day: dispatched, completed, red because a check failed. */
  const dawn = { id: 499, created_at: "2027-01-19T03:17:55Z", head_branch: "main", conclusion: "failure", event: "workflow_dispatch" }
  const decision = (fixtures: Record<string, unknown>, env: Record<string, string> = {}) => /skip=(\w+)/.exec(run(decide, fixtures, env).out)?.[1]

  it("skips a scheduled run when a run on main created the same UTC day completed its live tests, red or not", () => {
    const result = run(decide, { ...self, [runsPath]: { workflow_runs: [dawn] }, ...artifacts(499, "live-counts", "live-completed") })
    assert.strictEqual(/skip=(\w+)/.exec(result.out)?.[1], "true")
    assert.include(result.summary, "run 499")
  }, 30_000)

  it.each([
    ["the earlier run was cancelled", { ...self, [runsPath]: { workflow_runs: [{ ...dawn, conclusion: "cancelled" }] }, ...artifacts(499, "live-completed") }],
    ["the earlier run broke before the tests, or stopped at its deadline (no marker)", { ...self, [runsPath]: { workflow_runs: [dawn] }, ...artifacts(499, "live-counts", "live-tasks") }],
    ["its marker expired", { ...self, [runsPath]: { workflow_runs: [dawn] }, ...artifacts(499, { name: "live-completed", expired: true }) }],
    ["the earlier run was created the UTC day before", { ...self, [runsPath]: { workflow_runs: [{ ...dawn, created_at: "2027-01-18T23:59:00Z" }] }, ...artifacts(499, "live-completed") }],
    ["the earlier run was not on main", { ...self, [runsPath]: { workflow_runs: [{ ...dawn, head_branch: "test/x" }] }, ...artifacts(499, "live-completed") }],
    ["only a skipped run came before", { ...self, [runsPath]: { workflow_runs: [dawn] }, ...artifacts(499, "live-skipped") }],
    ["the only run listed is this one", { ...self, [runsPath]: { workflow_runs: [{ ...dawn, id: 500 }] }, ...artifacts(500, "live-completed") }],
    ["this run's creation cannot be read", { [runsPath]: { workflow_runs: [dawn] }, ...artifacts(499, "live-completed") }],
    ["this run's creation is unclear", { "repos/test/kliko/actions/runs/500": { created_at: null }, [runsPath]: { workflow_runs: [dawn] }, ...artifacts(499, "live-completed") }],
    ["the runs cannot be listed", { ...self, ...artifacts(499, "live-completed") }],
    ["the earlier run's artifacts cannot be listed", { ...self, [runsPath]: { workflow_runs: [dawn] } }]
  ])("runs the tests when %s", (_, fixtures) => {
    assert.strictEqual(decision(fixtures), "false")
  }, 30_000)

  it("keeps Monday's weekly checks: on a weekly day only a run that ran them counts", () => {
    const fixtures = (marker: string) => ({ ...self, [runsPath]: { workflow_runs: [dawn] }, ...artifacts(499, marker) })
    assert.strictEqual(decision(fixtures("live-completed"), { KLIKO_LIVE_WEEKLY: "1" }), "false")
    assert.strictEqual(decision(fixtures("live-completed-weekly"), { KLIKO_LIVE_WEEKLY: "1" }), "true")
    assert.strictEqual(decision(fixtures("live-completed-weekly")), "true", "a weekly run also counts on another day")
  }, 30_000)

  it("decides only for a scheduled run's first attempt: a dispatched run and any re-run always run", () => {
    const step = steps.find((s) => s.startsWith(`      - name: ${decide}\n`)) ?? ""
    assert.match(step, /\n {8}if: github\.event_name == 'schedule' && github\.run_attempt == 1\n/)
    assert.match(step, /\n {8}continue-on-error: true\n/, "a broken decision runs the tests")
  })

  it("lets a skipped run do nothing after the decision but keep its marker: no tests, issue, counts or tasks", () => {
    const after = steps.slice(steps.findIndex((s) => s.startsWith(`      - name: ${decide}\n`)) + 1)
    assert.isAbove(after.length, 8)
    for (const step of after) {
      const name = /^ {6}- name: (.*)$/m.exec(step)?.[1] ?? ""
      const condition = /^ {8}if: (.*)$/m.exec(step)?.[1] ?? ""
      if (name === "Mark the run as skipped" || name === "Keep the skipped marker") assert.strictEqual(condition, "steps.once.outputs.skip == 'true'", name)
      else if (name === "Keep the maintenance snapshot") assert.include(condition, "steps.maintenance.outcome == 'success'", name)
      else assert.include(condition, "steps.once.outputs.skip != 'true'", name)
    }
  })

  it("marks a run completed when every package finished, failures included, and not when one was stopped or none wrote results", () => {
    // `bun scripts/live-run.ts <results> …` stubbed: writes RESULTS (if any) where the workflow reads it.
    const bun = `#!/bin/sh\n[ -n "$RESULTS" ] && printf '%s' "$RESULTS" > "$2"\nexit 1\n`
    const completed = (results: string) => run("Run the live tests (output discarded)", {}, { RESULTS: results }, [], { bun }).completed
    assert.isTrue(completed(JSON.stringify({ success: false, numFailedTests: 3, unfinished: [] })))
    assert.isFalse(completed(JSON.stringify({ success: false, unfinished: ["omrin"] })))
    assert.isFalse(completed(""))
    assert.isFalse(completed("{not json"))
  }, 30_000)

  it("passes over skipped runs for the baseline and the earlier snapshots, still taking 7 nights", () => {
    // The 14 runs `gh run list --limit 14` gives, newest first. From 599 on every other one was skipped; 600's artifacts
    // cannot be listed, so it stays (read as missing later, never passed over unseen).
    const ids = Array.from({ length: 14 }, (_, i) => String(600 - i))
    const fixtures = Object.assign({}, ...ids.slice(1).map((id, i) => artifacts(Number(id), i % 2 === 0 ? "live-skipped" : "live-tasks")))
    const result = run(fetch, fixtures, { GITHUB_RUN_ATTEMPT: "1" }, ids)
    assert.deepStrictEqual(result.runs, ["600", "598", "596", "594", "592", "590", "588"])
    assert.notInclude(result.asked, "runs/587/", "no run is looked at once 7 nights are found")
    assert.include(result.asked, "--limit 14")
  }, 30_000)

  it("keeps a skipped run that was re-run: its second attempt's counts and tasks make it a night", () => {
    // 700: attempt 1 skipped (live-skipped), attempt 2 ran the tests (live-counts, live-tasks). 697 to 695: a re-run that
    // kept only its counts, only its tasks, or tasks since expired: each is a night. 699 and 694: skipped only.
    const fixtures = {
      ...artifacts(700, "live-skipped", "live-counts", "live-tasks"),
      ...artifacts(699, "live-skipped"),
      ...artifacts(698, "live-tasks"),
      ...artifacts(697, "live-skipped", "live-counts"),
      ...artifacts(696, "live-skipped", "live-tasks"),
      ...artifacts(695, "live-skipped", { name: "live-tasks", expired: true }),
      ...artifacts(694, "live-skipped")
    }
    const result = run(fetch, fixtures, { GITHUB_RUN_ATTEMPT: "1" }, ["700", "699", "698", "697", "696", "695", "694"])
    assert.deepStrictEqual(result.runs, ["700", "698", "697", "696", "695"])
  }, 30_000)
})
