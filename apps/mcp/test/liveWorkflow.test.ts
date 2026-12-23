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

  it("names each package's live describes \"live\" or \"live: …\", and its offline ones otherwise", () => {
    // The summary counts a package as proven only by tests under a top-level describe so named (`isLiveTest`):
    // a live describe named otherwise would make the night incomplete, an offline one so named would prove nothing.
    const packages = new URL("../../../packages/", import.meta.url)
    const files = readdirSync(packages).filter((pkg) => existsSync(new URL(`${pkg}/test/live.test.ts`, packages)))
    assert.isAbove(files.length, 0)
    for (const pkg of files) {
      const source = readFileSync(new URL(`${pkg}/test/live.test.ts`, packages), "utf8")
      const named = (title: string) => isLiveTest({ fullName: title, ancestorTitles: [title] })
      const gated = Array.from(source.matchAll(/^describe\.(?:skipIf|runIf)\(([^\n]*?)\)\(\s*"([^"]+)"/gm), (m) => ({ cond: m[1] ?? "", title: m[2] ?? "" }))
      const live = gated.filter(({ cond }) => /KLIKO_LIVE\b|\bLIVE\b|\bWEEKLY\b/.test(cond))
      assert.isAbove(live.length, 0, `${pkg}: a top-level describe gated on KLIKO_LIVE`)
      for (const { title } of live) assert.isTrue(named(title), `${pkg}: the live describe "${title}" is named "live" or "live: …"`)
      const offline = Array.from(source.matchAll(/^(?:describe|it(?:\.effect)?)\(\s*"([^"]+)"/gm), (m) => m[1] ?? "")
      for (const title of offline) assert.isFalse(named(title), `${pkg}: the offline "${title}" is not named like a live describe`)
    }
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
  const issueStep = (summary: string | undefined, open = true) => {
    const folder = mkdtempSync(join(tmpdir(), "live-issue-test-"))
    try {
      writeFileSync(join(folder, "before.md"), "# Live check: FAILED\n\n## Failed\n\n- opzet: live: Testdorp\n")
      writeFileSync(
        join(folder, "gh"),
        `#!/bin/sh\necho "$*" >> '${join(folder, "gh.log")}'\ncase "$1 $2" in "issue list") ${open ? "echo 130" : ":"};; "issue view") cat '${join(folder, "before.md")}';; esac\nexit 0\n`
      )
      chmodSync(join(folder, "gh"), 0o755)
      if (summary !== undefined) writeFileSync(join(folder, "summary.md"), summary)
      writeFileSync(join(folder, "step.sh"), script("Open, update or close the live-check issue"))
      execFileSync("bash", ["-e", join(folder, "step.sh")], {
        cwd: fileURLToPath(new URL("../../../", import.meta.url)),
        stdio: "ignore",
        env: { ...process.env, PATH: `${folder}${delimiter}${process.env["PATH"] ?? ""}`, RUNNER_TEMP: folder, RUN_URL: "https://example.invalid/run" }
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

  it("closes the issue only on a passing summary", () => {
    assert.isTrue(issueStep("# Live check: passed\n").some((line) => line.startsWith("issue close 130")))
    assert.isFalse(issueStep("# Live check: FAILED (incomplete)\n").some((line) => line.startsWith("issue close")))
  }, 30_000)
})
