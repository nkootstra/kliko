/**
 * A counts line cut off (`scripts/live-run.ts`, `scripts/live-summary.ts`): the night keeps its summary, the other
 * lines and the next package's counts, and never passes.
 */
import { assert, describe, it } from "@effect/vitest"
import { execFileSync } from "node:child_process"
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { fileURLToPath } from "node:url"
import { maintenanceSnapshot, readReports, summarise } from "../../../scripts/live-summary.ts"

const passing = {
  success: true,
  numFailedTests: 0,
  numFailedTestSuites: 0,
  testResults: [{ name: "/x/packages/opzet/test/live.test.ts", status: "passed", assertionResults: [{ fullName: "live: Testdorp", status: "passed" }] }]
}
describe("live-run and live-summary: a counts line cut off", () => {
  it("reads the other lines, and never passes the run", () => {
    const { reports, unreadable } = readReports(`{"entry":"a","tried":6}\n{"entry":"b","tri\n[1]\n\n{"entry":"c","tried":6}\n`)
    assert.deepStrictEqual(reports.map((r) => r["entry"]), ["a", "c"])
    assert.strictEqual(unreadable, 2)
    const { markdown, passed } = summarise({ ...passing, unreadableReports: 1 }, reports)
    assert.isFalse(passed)
    assert.strictEqual(maintenanceSnapshot("", markdown, "1").status, "incomplete")
  })

  it("keeps the night's summary, and the next package's counts", () => {
    const folder = mkdtempSync(join(tmpdir(), "live-run-test-"))
    // A stand-in for `bunx vitest …`: each package passes; "cut" leaves its last counts line unfinished.
    writeFileSync(
      join(folder, "bunx"),
      [
        "#!/bin/sh",
        "for a; do case $a in --outputFile=*) out=${a#--outputFile=};; esac; [ \"$last\" = --project ] && name=$a; last=$a; done",
        `printf '{"success":true,"numFailedTests":0,"numFailedTestSuites":0,"testResults":[{"name":"/r/packages/%s/test/live.test.ts","status":"passed","assertionResults":[{"fullName":"live: Testdorp","status":"passed"}]}]}' "$name" > "$out"`,
        `printf '{"entry":"%s","code":"0000","tried":6,"nextYear":6}\\n' "$name" >> "$KLIKO_LIVE_REPORT"`,
        `[ "$name" = cut ] && printf '{"entry":"cut","tri' >> "$KLIKO_LIVE_REPORT"`,
        // "after" ends last, so its counts come right after the cut-off line.
        `[ "$name" = after ] && sleep 1`,
        "exit 0",
        ""
      ].join("\n")
    )
    chmodSync(join(folder, "bunx"), 0o755)
    const script = (name: string) => fileURLToPath(new URL(`../../../scripts/${name}`, import.meta.url))
    const results = join(folder, "results.json")
    const report = join(folder, "report.jsonl")
    try {
      execFileSync("bun", [script("live-run.ts"), results, "1", "cut", "after"], {
        stdio: "ignore",
        env: { ...process.env, PATH: `${folder}${delimiter}${process.env["PATH"] ?? ""}`, KLIKO_LIVE_REPORT: report }
      })
      let summary = ""
      try {
        summary = execFileSync("bun", [script("live-summary.ts"), results, report], {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
          env: { ...process.env, KLIKO_VITEST_EXIT: "0", KLIKO_LIVE_SEED: "", KLIKO_LIVE_BASELINE: "", KLIKO_LIVE_COUNTS: "" }
        })
      } catch (error) {
        // Exit 1: the run did not pass. What it printed is the summary.
        summary = String((error as { stdout?: unknown }).stdout ?? "")
      }
      assert.match(summary, /^# Live check: FAILED \(incomplete\)\n/)
      assert.include(summary, "1 line of the live tests' counts could not be read")
      assert.include(summary, "| cut | 0000 | 6 | 6 |")
      assert.include(summary, "| after | 0000 | 6 | 6 |", "the next package's first line is read")
    } finally {
      rmSync(folder, { recursive: true })
    }
  }, 30_000)
})
