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
import * as Schema from "effect/Schema"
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
    assert.strictEqual(maintenanceSnapshot(markdown, "1").status, "incomplete")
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

describe("live-summary: any counts file, some lines cut off", () => {
  // A counts line: an object written whole or cut off somewhere inside, a line that is JSON but no object, or a blank one.
  const line = Schema.Union([
    Schema.Struct({
      object: Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Int])),
      cut: Schema.UndefinedOr(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 })))
    }),
    Schema.Struct({ other: Schema.Literals(["[1]", "3", "null", '"text"', "true"]) }),
    Schema.Struct({ blank: Schema.Literals(["", "  "]) })
  ])
  /** The line as written: a cut one keeps a strict prefix of its JSON, at least its opening brace. */
  const written = (l: typeof line.Type): string => {
    if ("blank" in l) return l.blank
    if ("other" in l) return l.other
    const json = JSON.stringify(l.object)
    return l.cut === undefined ? json : json.slice(0, 1 + (l.cut % (json.length - 1)))
  }

  it.prop("reads every whole object in order, counts every other line that is not blank, and never passes with one", { lines: Schema.Array(line) }, ({ lines }) => {
    const { reports, unreadable } = readReports(lines.map(written).join("\n"))
    const whole = lines.flatMap((l) => ("object" in l && l.cut === undefined ? [JSON.stringify(l.object)] : []))
    const unread = lines.filter((l) => "other" in l || ("object" in l && l.cut !== undefined)).length
    assert.deepStrictEqual(reports.map((r) => JSON.stringify(r)), whole)
    assert.strictEqual(unreadable, unread)
    if (unreadable > 0) assert.isFalse(summarise({ ...passing, unreadableReports: unreadable }, reports).passed)
  })
})
