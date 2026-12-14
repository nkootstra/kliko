/**
 * Summarises a nightly live run for a public log: which municipalities passed,
 * and per municipality only counts. Reads vitest's JSON results and the live
 * tests' `KLIKO_LIVE_REPORT` lines; never prints a failure message, because one
 * could quote an address.
 *
 *   bun scripts/live-summary.ts <vitest-results.json> <report.jsonl>
 *
 * Writes Markdown to stdout and exits 1 when any live test failed or none ran.
 */
import { existsSync, readFileSync } from "node:fs"

const [resultsPath = "live-results.json", reportPath = "live-report.jsonl"] = process.argv.slice(2)

interface Assertion { readonly fullName: string; readonly status: string }
interface Results { readonly testResults?: ReadonlyArray<{ readonly name: string; readonly assertionResults: ReadonlyArray<Assertion> }> }

/** Anything that could be part of an address goes: digits and postcode-like runs. */
const scrub = (text: string) => text.replace(/\d{4}\s?[A-Z]{2}/g, "####XX").replace(/\d+/g, "#")

const results: Results = existsSync(resultsPath) ? JSON.parse(readFileSync(resultsPath, "utf8")) : {}
const tests = (results.testResults ?? [])
  .filter((file) => file.name.endsWith("live.test.ts"))
  .flatMap((file) => file.assertionResults.map((a) => ({ package: file.name.split("/packages/")[1]?.split("/")[0] ?? "?", ...a })))
const ran = tests.filter((t) => t.status === "passed" || t.status === "failed")
const failed = ran.filter((t) => t.status === "failed")

const lines = existsSync(reportPath) ? readFileSync(reportPath, "utf8").split("\n").filter((l) => l.trim() !== "") : []
const reports = lines.map((l) => JSON.parse(l) as Record<string, unknown>)
const count = (r: Record<string, unknown>, k: string) => (typeof r[k] === "number" ? String(r[k]) : "")

const out: Array<string> = []
out.push(`# Live check: ${failed.length === 0 && ran.length > 0 ? "passed" : "FAILED"}`, "")
out.push(`${ran.length - failed.length} of ${ran.length} live tests passed. Counts only; no address is ever printed.`, "")
if (failed.length > 0) {
  out.push("## Failed", "", ...failed.map((t) => `- ${t.package}: ${scrub(t.fullName)}`), "")
}
if (reports.length > 0) {
  out.push("## Counts per municipality", "")
  out.push("| Entry | CBS | Tried | Next year | This year only | No schedule | Not found | Elsewhere | Failures |")
  out.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- |")
  for (const r of reports.filter((r) => typeof r["tried"] === "number")) {
    const notFound = ["missed", "missedPlain", "missedSuffix"].reduce((n, k) => n + (typeof r[k] === "number" ? (r[k] as number) : 0), 0)
    // A flaky lookup failed once and answered when asked again: listed, but it doesn't fail the run.
    // differentDays: homes where Kliko's days differ from the collector's own (counts only).
    const failures = ["failed", "flaky", "differentDays"].flatMap((k) => (Array.isArray(r[k]) ? r[k] : []).map((f) => scrub(String(f)))).join(", ")
    // A tolerant municipality whose nightly sample broke 1 in 30 was asked again about fresh homes
    // and judged on those alone (LiveSample.nextYearVerdict): its own row, after the first.
    const recheck = r["recheck"] === true ? " (recheck)" : ""
    out.push(`| ${scrub(String(r["entry"] ?? r["tenant"] ?? r["deployment"] ?? "?"))}${typeof r["stratum"] === "string" ? `: ${scrub(r["stratum"])}` : ""}${recheck} | ${String(r["code"] ?? "")} | ${count(r, "tried")} | ${count(r, "nextYear") || count(r, "dated")} | ${count(r, "thisYearOnly")} | ${count(r, "noSchedule")} | ${notFound} | ${count(r, "elsewhere")} | ${failures} |`)
  }
}
// Municipalities per label: a recheck's line is the same municipality, so it is counted once.
const unmapped = new Map<string, Set<string>>()
for (const r of reports) {
  const labels = [...(Array.isArray(r["unknownPairs"]) ? r["unknownPairs"] : []), ...(Array.isArray(r["unknownTypes"]) ? r["unknownTypes"] : [])]
  const where = `${String(r["entry"] ?? r["tenant"] ?? r["deployment"] ?? "?")}:${String(r["code"] ?? "")}:${String(r["stratum"] ?? "")}`
  for (const pair of labels) {
    unmapped.set(String(pair), (unmapped.get(String(pair)) ?? new Set<string>()).add(where))
  }
}
if (unmapped.size > 0) {
  out.push("", "## Waste types without a mapping", "", "Shown to users under the collector's own label, and counted as something to put out. Map one in its package's `schemas/PickupType.ts` (or a deployment's `icons`) once its meaning is clear; a drop-off must become `MOBILE_DROP_OFF`.", "")
  out.push("| Code and label | Municipalities |", "| --- | --- |")
  for (const [pair, n] of [...unmapped].map(([p, w]) => [p, w.size] as const).sort((a, b) => b[1] - a[1])) out.push(`| ${scrub(pair).replace(/\|/g, " / ")} | ${n} |`)
}
// Amsterdam's weekly checks: field names, Kliko's fixed reasons and public file paths, never a value.
const listOf = (k: string) => reports.flatMap((r) => (Array.isArray(r[k]) ? r[k] : []).map((v) => scrub(String(v))))
const weekly = reports.filter((r) => r["stratum"] === "weekly survey" || r["stratum"] === "Amsterdam app code")
if (weekly.length > 0) {
  out.push("", "## Amsterdam, weekly checks", "")
  for (const r of weekly.filter((r) => r["stratum"] === "weekly survey")) out.push(`- Whole-table survey: ${count(r, "values")} rule values read.`)
  for (const u of listOf("unknownRuleValues")) out.push(`  - Not read: ${u.replace(/\|/g, " / ")}`)
  for (const r of weekly.filter((r) => r["stratum"] === "Amsterdam app code")) out.push(`- Amsterdam App code: ${count(r, "files")} files watched.`)
  for (const f of listOf("changedAppFiles")) out.push(`  - Changed: \`${f}\` in github.com/Amsterdam/aapp_api_services`)
}
console.log(out.join("\n"))
process.exit(failed.length === 0 && ran.length > 0 ? 0 : 1)
