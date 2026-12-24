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
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { LiveSample } from "../packages/pdok/testing/index.ts"
import { type Bar, barOn, contractSignals, type NightCounts, nightCounts, readNight, signalsSection } from "./live-signals.ts"

interface Assertion {
  readonly fullName: string
  /** vitest's JSON reporter: the names of the test's `describe`s, outermost first, and its own name. */
  readonly ancestorTitles?: ReadonlyArray<string>
  readonly title?: string
  readonly status: string
  readonly failureMessages?: ReadonlyArray<string> | null
}
/** One test file's results; `startTime` and `endTime` are vitest's (milliseconds since the epoch). */
interface FileResult {
  readonly status?: string
  readonly name: string
  readonly assertionResults: ReadonlyArray<Assertion>
  readonly startTime?: number
  readonly endTime?: number
}
export interface Results {
  readonly testResults?: ReadonlyArray<FileResult>
  readonly success?: boolean
  readonly numFailedTestSuites?: number
  readonly numFailedTests?: number
  readonly vitestExit?: number
  /** The packages whose live tests were stopped or wrote no results (`scripts/live-run.ts`). */
  readonly unfinished?: ReadonlyArray<string>
  /** Lines of the counts file that are no JSON object (a line cut off): left out, and the run is incomplete. */
  readonly unreadableReports?: number
}

/** The counts file's lines as objects; a line that is no JSON object is counted, never read, and never stops the summary. */
export const readReports = (text: string): { readonly reports: ReadonlyArray<Record<string, unknown>>; readonly unreadable: number } => {
  const reports: Array<Record<string, unknown>> = []
  let unreadable = 0
  for (const line of text.split("\n").filter((l) => l.trim() !== "")) {
    try {
      const value: unknown = JSON.parse(line)
      if (typeof value === "object" && value !== null && !Array.isArray(value)) reports.push(value as Record<string, unknown>)
      else unreadable++
    } catch {
      unreadable++
    }
  }
  return { reports, unreadable }
}

/** The package a live test file belongs to, from its path. */
const packageOf = (file: FileResult) => file.name.split("/packages/")[1]?.split("/")[0] ?? "?"

/**
 * Wall time per package: each package's live test files, from start to end, in minutes, slowest first.
 * Timing only: the package name and a number, never a test name. Files without times are left out.
 */
const timed = (results: Results) =>
  (results.testResults ?? []).filter((file) =>
    file.name.endsWith("live.test.ts") && typeof file.startTime === "number" && typeof file.endTime === "number" && file.endTime >= file.startTime)

const nonNegative = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const stageTiming = Schema.Struct({ calls: nonNegative, ms: nonNegative })
const isSampleTiming = Schema.is(Schema.Struct({
  draw: stageTiming,
  resolve: stageTiming,
  pickups: stageTiming,
  portal: stageTiming
}))

const toMinutes = (ms: number) => Math.round(ms / 6_000) / 10

export const timings = (results: Results): ReadonlyArray<{ readonly package: string; readonly minutes: number }> => {
  const files = timed(results)
  const byPackage = new Map<string, number>()
  for (const file of files) byPackage.set(packageOf(file), (byPackage.get(packageOf(file)) ?? 0) + ((file.endTime ?? 0) - (file.startTime ?? 0)))
  return [...byPackage].map(([name, ms]) => ({ package: name, minutes: toMinutes(ms) })).sort((a, b) => b.minutes - a.minutes)
}

/**
 * The run's own span: from the earliest live test file's start to the latest one's end, in minutes; the number
 * to compare with the job's 120 minutes. Undefined when no live test file carries times.
 */
export const span = (results: Results): number | undefined => {
  const files = timed(results)
  if (files.length === 0) return undefined
  const start = Math.min(...files.map((file) => file.startTime ?? 0))
  const end = Math.max(...files.map((file) => file.endTime ?? 0))
  return toMinutes(end - start)
}

/**
 * Anything that could be part of an address goes: digits and postcode-like runs. An HTTP status in the fixed wording
 * every SDK builds (`Upstream.toUnavailable`: "<operation>: HTTP 429") stays: it is no part of an address, and
 * without it a rate limit (429), a block (403) and an outage (503) read alike in the public log.
 */
export const scrub = (text: string) =>
  text.replace(/\d{4}\s?[A-Z]{2}/g, "####XX").replace(/(HTTP [1-5]\d\d)(?!\d)|\d+/g, (_, status: string | undefined) => status ?? "#")

/**
 * A `-t` pattern that reruns exactly this test. vitest matches `-t` against the full name with the
 * `describe` names joined by " > ", not by spaces as `fullName` has them, so the printed name alone
 * matches nothing where tests are nested (Opzet's host blocks). Built from the scrubbed names: each
 * masked number becomes `\d+`, regex characters are escaped, and the characters a shell reads inside
 * double quotes (`$`, a backtick, `"`, a backslash, and `!`, which interactive bash and zsh expand even
 * there and even escaped) become `.`, so the pattern pastes as `-t "<pattern>"`. An HTTP status, which
 * `scrub` keeps, is masked as well, so the pattern holds no digit.
 */
export const rerunPattern = (assertion: Pick<Assertion, "fullName" | "ancestorTitles" | "title">): string =>
  (assertion.title === undefined ? [assertion.fullName] : [...(assertion.ancestorTitles ?? []), assertion.title])
    .map((name) =>
      scrub(name)
        // `scrub` keeps an HTTP status; masked here too, so the pattern holds no digit whatever a title says.
        .replace(/\bHTTP [1-5]\d\d(?!\d)/g, "HTTP #")
        .replace(/[.*+?^${}()|[\]\\"`!]/g, (ch) => ("$`\"\\!".includes(ch) ? "." : `\\${ch}`))
        .replace(/#/g, "\\d+"))
    .join(" > ")

/**
 * A failure that is a person's task rather than a fault: the test's first failed assertion starts with "due"
 * (a dated move or start, a publication watch, an expiring key; see `.github/live-check.md`). Read only to
 * sort the failure, never printed: a message could quote an address.
 */
export const isDue = (assertion: Assertion): boolean => /^AssertionError: due[: ]/.test(assertion.failureMessages?.[0] ?? "")

/**
 * A test of a package's live suite proper: under a top-level `describe` named "live" or "live: …". Some
 * `live.test.ts` files hold offline tests too (Opzet's, Omrin's, Reinis's, Irado's, ROVA's), which run when every
 * live test is skipped and prove nothing about a municipality. `liveWorkflow.test.ts` keeps the naming true.
 */
export const isLiveTest = (assertion: Pick<Assertion, "fullName" | "ancestorTitles">): boolean =>
  /^live(:|$)/.test(assertion.ancestorTitles?.[0] ?? assertion.fullName)

/**
 * PDOK's status when a test failed because PDOK refused a draw (403 or 429): read from the test's first failure
 * message, which then holds the sampler's fixed words: the error's own message (`SampleShort: refused by PDOK: HTTP
 * 429`, `LiveSample.refusedWording`), or its tag with the status (`SampleFailed HTTP 429`, `LiveSample.failureTag`)
 * where a test reduced it to that, as a publication watch's "could not judge" does. Read only to sort the failure,
 * never printed.
 */
export const refusedStatusOf = (assertion: Assertion): number | undefined => {
  const status = (assertion.failureMessages?.[0] ?? "").match(/(?:refused by PDOK: |\bSample(?:Short|Failed) )HTTP (403|429)(?!\d)/)?.[1]
  return status === undefined ? undefined : Number(status)
}

/**
 * PDOK's refusals in the counts: a draws line's `refused` (`LiveSample.reportDraws`), and an outcome tagged with one
 * (`SampleShort HTTP 429`, `LiveSample.failureTag`: a watch's failure, a stopped sample), or a survey stopped by one
 * (`stopped`: `… (refused by PDOK: HTTP 429)`). Statuses only.
 */
export const reportedRefusals = (reports: ReadonlyArray<Record<string, unknown>>): ReadonlyArray<number> =>
  reports.flatMap((r) => {
    const drawn = typeof r["draws"] === "string" && typeof r["refused"] === "number" && LiveSample.REFUSED_STATUSES.includes(r["refused"]) ? [r["refused"]] : []
    // `failed` outcomes, and a survey's `stopped` reason (Ximmio's type survey).
    const tagged = [...(Array.isArray(r["failed"]) ? r["failed"] : []), ...(typeof r["stopped"] === "string" ? [r["stopped"]] : [])].flatMap((outcome) => {
      const status = String(outcome).match(/(?:refused by PDOK: |\bSample(?:Short|Failed) )HTTP (403|429)(?!\d)/)?.[1]
      return status === undefined ? [] : [Number(status)]
    })
    return [...drawn, ...tagged]
  })

/** The summary's Markdown, and whether the run passed: some live test ran in every package, none failed and PDOK refused no draw. */
export const summarise = (
  results: Results,
  reports: ReadonlyArray<Record<string, unknown>>,
  seed?: number,
  samples = 4,
  nights: ReadonlyArray<NightCounts> = [],
  bar: Bar = barOn(today())
): { readonly markdown: string; readonly passed: boolean } => {
  const files = (results.testResults ?? []).filter((file) => file.name.endsWith("live.test.ts"))
  const tests = files.flatMap((file) => file.assertionResults.map((a) => ({ package: packageOf(file), ...a })))
  const ran = tests.filter((t) => t.status === "passed" || t.status === "failed")
  const failed = ran.filter((t) => t.status === "failed")
  // A suite can fail during collection without producing any failed assertion.
  const unfinished = results.unfinished ?? []
  const unreadable = results.unreadableReports ?? 0
  // A package none of whose live tests ran (all skipped, or its file failed to load) proved nothing, even when its
  // process passed or its offline tests ran: never a pass, and named, so the issue lists it.
  const liveRan = ran.filter(isLiveTest)
  const noneRan = [...new Set(files.map(packageOf))].filter((name) => !liveRan.some((t) => t.package === name)).sort()
  const incomplete = liveRan.length === 0 || unfinished.length > 0 || unreadable > 0 || noneRan.length > 0 ||
    files.some((f) => f.status === "failed" && !f.assertionResults.some((a) => a.status === "failed")) ||
    (results.numFailedTests ?? 0) > failed.length ||
    (failed.length === 0 && (results.success === false || (results.numFailedTestSuites ?? 0) > 0 || (results.vitestExit ?? 0) !== 0))
  // PDOK refusing a draw: a failure, never a pass or due, and never to be rerun until PDOK answers again.
  const refusals = [...new Set([...failed.flatMap((t) => { const status = refusedStatusOf(t); return status === undefined ? [] : [status] }), ...reportedRefusals(reports)])].sort()
  const passed = !incomplete && failed.length === 0 && refusals.length === 0
  // The packages that met a refusal lose their rerun commands; a refusal in the counts that no failing test names
  // cannot be placed, and then no package is rerun. The rest may be rerun once PDOK answers again.
  const refusedPackages = new Set(failed.filter((t) => refusedStatusOf(t) !== undefined).map((t) => t.package))
  const rerunNone = refusals.length > 0 && refusedPackages.size === 0
  const rerunnable = failed.filter((t) => !rerunNone && !refusedPackages.has(t.package))
  const waitNote = "PDOK refused draws tonight: wait until it answers again before rerunning anything (see .github/live-check.md)."

  const count = (r: Record<string, unknown>, k: string) => (typeof r[k] === "number" ? String(r[k]) : "")

  const out: Array<string> = []
  out.push(`# Live check: ${passed ? "passed" : incomplete ? "FAILED (incomplete)" : "FAILED"}`, "")
  const dueCount = failed.filter(isDue).length
  out.push(`${ran.length - failed.length} of ${ran.length} live tests passed${dueCount > 0 ? `; ${dueCount} of the ${failed.length} failing are due` : ""}. Counts only; no address is ever printed.`, "")
  if (unreadable > 0) out.push(`${unreadable} line${unreadable === 1 ? "" : "s"} of the live tests' counts could not be read and ${unreadable === 1 ? "is" : "are"} left out, so the run counts as incomplete.`, "")
  // The run's seed, and nothing else about its homes: with it a failing home can be drawn again (see
  // `.github/live-check.md`). Plain lines, no bullets: the issue's comparison (changeKey) never sees it, so a
  // seed that changes every night is no change.
  if (seed !== undefined) {
    const rerunLine = `Rerun a package with the same homes: \`KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=${samples} KLIKO_LIVE_SEED=${seed} bunx vitest run --project <pkg> test/live.test.ts\``
    out.push("## Run seed", "", `Seed: ${seed}`, "", ...(refusals.length === 0
      ? [rerunLine]
      : rerunNone
      ? [`${waitNote} No package is to be rerun: the refusal is in the counts, not in a test, so which package met it is not known.`]
      : [`${waitNote} Never rerun ${[...refusedPackages].sort().join(", ")}, which met it, until then.`, "", rerunLine]), "")
  }
  if (failed.length > 0 || unfinished.length > 0 || noneRan.length > 0 || refusals.length > 0) {
    // Due first: a reminder to act on. The lines are the same as before the split, so the issue's comparison
    // (changeKey) reads them the same; the group headings only sort them.
    const line = (t: (typeof failed)[number]) => `- ${t.package}: ${scrub(t.fullName)}`
    const refused = failed.filter((t) => refusedStatusOf(t) !== undefined)
    const due = failed.filter((t) => isDue(t) && refusedStatusOf(t) === undefined)
    const broken = failed.filter((t) => !isDue(t) && refusedStatusOf(t) === undefined)
    out.push("## Failed", "")
    // First: PDOK refused the runner, so every sample after it stopped. Nothing to rerun until PDOK answers again.
    if (refusals.length > 0) {
      out.push(
        "### Refused by PDOK: stop, do not rerun until it answers again, see .github/live-check.md",
        "",
        `PDOK answered ${refusals.map((status) => `HTTP ${status}`).join(" and ")} to a draw; the samples stopped there.`,
        "",
        ...refused.map((t) => `${line(t)} (HTTP ${refusedStatusOf(t) ?? ""})`),
        ...(refused.length > 0 ? [""] : [])
      )
    }
    // Under this heading, so the issue's comparison (changeKey) sees a package that stops finishing.
    if (unfinished.length > 0) {
      out.push("### Did not finish: stopped at the time limit, or crashed; nothing is known about its municipalities", "", ...unfinished.map((name) => `- ${name}: its live tests did not finish`), "")
    }
    if (noneRan.length > 0) {
      out.push("### No live test ran: skipped, or the file failed to load; nothing is known about its municipalities", "", ...noneRan.map((name) => `- ${name}: none of its live tests ran`), "")
    }
    if (due.length > 0) out.push("### Due: a dated reminder or a publication, see .github/live-check.md", "", ...due.map(line), "")
    if (broken.length > 0) out.push(...(due.length > 0 || unfinished.length > 0 || noneRan.length > 0 || refusals.length > 0 ? ["### Failing: look at it", ""] : []), ...broken.map(line), "")
  }
  // How to rerun each failing test alone. Plain lines in a code block, no bullets: the issue's comparison
  // (changeKey) reads only the Failed list and the watches.
  // A package that met PDOK's refusal gets none: it is not to be rerun until PDOK answers again.
  if (rerunnable.length > 0 && seed !== undefined) {
    out.push(
      "<details><summary>Rerun one failing test with the night's homes</summary>",
      "",
      ...(refusals.length > 0 ? [`${waitNote} The packages that met it are left out here.`, ""] : []),
      "```sh",
      ...rerunnable.map((t) =>
        `KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=${samples} KLIKO_LIVE_SEED=${seed} bunx vitest run --project ${t.package} packages/${t.package}/test/live.test.ts -t "${rerunPattern(t)}"`),
      "```",
      "",
      "A test that draws on an area an earlier test already drew on gets other homes alone: see `.github/live-check.md`.",
      "",
      "</details>",
      ""
    )
  }
  // One row per platform: how many of its tests ran, passed, are due or failing.
  if (ran.length > 0) {
    const platforms = [...new Set(tests.map((t) => t.package))].sort()
    out.push("## Per platform", "", "| Platform | Ran | Passed | Due | Failing | Skipped |", "| --- | --- | --- | --- | --- | --- |")
    for (const platform of platforms) {
      const mine = tests.filter((t) => t.package === platform)
      const ranHere = mine.filter((t) => t.status === "passed" || t.status === "failed")
      const failedHere = ranHere.filter((t) => t.status === "failed")
      const dueHere = failedHere.filter(isDue).length
      out.push(`| ${platform} | ${ranHere.length} | ${ranHere.length - failedHere.length} | ${dueHere} | ${failedHere.length - dueHere} | ${mine.length - ranHere.length} |`)
    }
    out.push("")
  }
  // Areas a live test skipped (LiveSample.tooFew): never a pass, so each is listed with its reason and count.
  const skipped = reports.filter((r) => typeof r["skipped"] === "string")
  if (skipped.length > 0) {
    out.push("## Skipped, not proven", "", ...skipped.map((r) =>
      `- ${scrub(String(r["entry"] ?? r["tenant"] ?? r["deployment"] ?? "?"))}${typeof r["stratum"] === "string" ? `: ${scrub(r["stratum"])}` : ""}, CBS ${String(r["code"] ?? "")}: ${scrub(String(r["skipped"]))}${typeof r["available"] === "number" ? ` (${r["available"]} available)` : ""}`), "")
  }
  // Homes only the data API knows (BurgerPortaal's `apiOnly`): accepted by the owner, at most 1 in 30 of a collector's homes per night,
  // so they pass; listed with their counts and fixed verdicts so a rise is seen.
  const apiOnly = reports.filter((r) => typeof r["apiOnly"] === "number" && r["apiOnly"] > 0)
  if (apiOnly.length > 0) {
    out.push("## Known to the data API only (accepted, at most 1 in 30)", "", ...apiOnly.map((r) =>
      `- ${scrub(String(r["entry"] ?? "?"))}${typeof r["stratum"] === "string" ? `: ${scrub(r["stratum"])}` : ""}, CBS ${String(r["code"] ?? "")}: ${count(r, "apiOnly")} of ${count(r, "tried")}${Array.isArray(r["apiOnlyVerdicts"]) && r["apiOnlyVerdicts"].length > 0 ? ` (${r["apiOnlyVerdicts"].map((v) => scrub(String(v))).join("; ")})` : ""}`), "")
  }
  // Homes ROVA's GRIP refused (packages/rova/test/gripDiagnostic.ts): whether each one's calendar has days, read once.
  // A diagnostic: those homes failed or were flaky all the same, so this section never passes or fails a run.
  const gripOf = (r: Record<string, unknown>) => {
    const g = r["gripRefused"]
    const n = (k: string) => (typeof g === "object" && g !== null && k in g && typeof Reflect.get(g, k) === "number" ? Number(Reflect.get(g, k)) : 0)
    return { published: n("published"), unpublished: n("unpublished"), unread: n("unread") }
  }
  const gripRefused = reports.filter((r) => { const g = gripOf(r); return g.published + g.unpublished + g.unread > 0 })
  if (gripRefused.length > 0) {
    out.push("## Homes GRIP refused, by their calendar (a diagnostic, never a verdict)", "", ...gripRefused.map((r) => {
      const g = gripOf(r)
      return `- ${scrub(String(r["entry"] ?? "?"))}, CBS ${String(r["code"] ?? "")}: ${g.published + g.unpublished + g.unread} refused: ${g.published} published, ${g.unpublished} unpublished, ${g.unread} unread`
    }), "")
  }
  // A report, never a verdict (`Testing.stoppedTypes`): a collection that stops while the home's others go on, per
  // type. A collection can end for good reasons, so this section never passes or fails a run. The field is
  // `stoppedTypes` (counts by type), never `stopped` (the fixed wording of a test that was stopped, `live-signals.ts`).
  const stoppedOf = (r: Record<string, unknown>): ReadonlyArray<readonly [string, number]> => {
    const s = r["stoppedTypes"]
    return typeof s === "object" && s !== null
      ? Object.entries(s).filter((e): e is [string, number] => typeof e[1] === "number" && e[1] > 0).sort(([a], [b]) => a.localeCompare(b))
      : []
  }
  const stopped = reports.filter((r) => stoppedOf(r).length > 0)
  if (stopped.length > 0) {
    out.push(
      "## Collections that stop while the home's others go on (a report, never a verdict)",
      "",
      "Homes with days of a type up to the cut-off (31 January in December, otherwise two weeks out, or the collector's own window) and none from then through a year ahead, while another kerbside type goes on; seasonal collections not counted, nor a stretch under eight weeks. Check whether the collector ended it or left it out. Expected, not new: Ermelo's paper (Omrin, left out of 2027, said so to residents), Oudewater's GREEN, GREY and PACKAGES (Ximmio, left out of 2027 for some homes, said so to residents) and Assen's GREY and PACKAGES (merged into GREY_PACKAGES from 2027).",
      "",
      ...stopped.map((r) =>
        `- ${scrub(String(r["entry"] ?? r["tenant"] ?? r["deployment"] ?? "?"))}${typeof r["stratum"] === "string" ? `: ${scrub(r["stratum"])}` : ""}${r["recheck"] === true ? " (recheck)" : ""}, CBS ${String(r["code"] ?? "")}: ${stoppedOf(r).map(([type, n]) => `${scrub(type)} ${n}`).join(", ")} of ${count(r, "tried") || "?"} homes`),
      ""
    )
  }
  // Publication watches and reminders (PublicationWatch.report/remind): what a person must look at, by verdict.
  // The name is the test's own fixed wording ("GAD 2027"), so its year stays; a postcode-like run still goes.
  const watches = reports.filter((r) => typeof r["watch"] === "string")
  if (watches.length > 0) {
    const num = (r: Record<string, unknown>, k: string) => (typeof r[k] === "number" ? r[k] : 0)
    const name = (r: Record<string, unknown>) => String(r["watch"]).replace(/\d{4}\s?[A-Z]{2}/g, "####XX")
    const judged = (r: Record<string, unknown>) =>
      typeof r["asked"] === "number" ? ` (${num(r, "published") + num(r, "notYet")} of ${count(r, "asked")} homes judged${count(r, "published") !== "0" ? `, ${count(r, "published")} published` : ""}${Array.isArray(r["failed"]) && r["failed"].length > 0 ? `, ${r["failed"].length} failed` : ""})` : ""
    const group = (verdict: string, heading: string) => {
      const these = watches.filter((r) => r["verdict"] === verdict)
      if (these.length > 0) out.push(`### ${heading}`, "", ...these.map((r) => `- ${name(r)}${typeof r["code"] === "string" && r["code"] !== "" ? `, CBS ${r["code"]}` : ""}${judged(r)}`), "")
    }
    out.push("## Publication watches", "")
    group("due", "Due: act on it")
    group("unjudged", "Could not judge: look at the watch")
    group("notYet", "Not yet")
    group("switched", "Switched: kept in the registry, so days before the switch stay gaps")
  }
  // What kind of upstream change tonight's counts point at (scripts/live-signals.ts); not part of the issue's change key.
  out.push(...signalsSection(contractSignals(reports, scrub, nights, bar), nights.length))
  if (reports.filter((r) => typeof r["tried"] === "number").length > 0) {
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
  // Each sampled area's draws (LiveSample.reportDraws): PDOK's count and the draws its key took, so a rerun at the run's
  // seed can check it asked for the same offsets. The last line per area and namespace stands (a recheck continues the
  // key). Collapsed: one row per area, counts and the test's own filter only.
  const drawLines = new Map<string, Record<string, unknown>>()
  for (const r of reports.filter((r) => typeof r["draws"] === "string" && typeof r["holds"] === "number" && typeof r["drawn"] === "number")) {
    drawLines.set(`${String(r["namespace"] ?? "")}|${String(r["draws"])}|${String(r["filter"] ?? "")}`, r)
  }
  if (drawLines.size > 0) {
    out.push("", "<details><summary>Draws per area, for a rerun at this seed</summary>", "", "A rerun at the same seed and samples asks PDOK for the same offsets when its own lines show the same PDOK count and draws (see .github/live-check.md).", "")
    out.push("| CBS | Filter | Key | PDOK count | Draws |", "| --- | --- | --- | --- | --- |")
    for (const r of drawLines.values()) {
      out.push(`| ${String(r["draws"]).replace(/[^0-9]/g, "")} | ${scrub(String(r["filter"] ?? "")).replace(/\|/g, " / ")} | ${scrub(String(r["namespace"] ?? ""))} | ${String(r["holds"])} | ${String(r["drawn"])} |`)
    }
    out.push("", "</details>")
  }
  const samplesTimed = reports.filter((r) => r["entry"] === "burgerportaal").map((r) => r["timing"]).filter(isSampleTiming)
  if (samplesTimed.length > 0) {
    out.push("", "## BurgerPortaal sample timing", "",
      "Completed samples only. Portal time includes its pacing. Outer pauses and neighbour checks are excluded.", "",
      "| Stage | Operations | Total ms |", "| --- | ---: | ---: |")
    for (const stage of ["draw", "resolve", "pickups", "portal"] as const) {
      const calls = samplesTimed.reduce((n, t) => n + t[stage].calls, 0)
      const ms = samplesTimed.reduce((n, t) => n + t[stage].ms, 0)
      out.push(`| ${stage} | ${calls} | ${ms} |`)
    }
  }
  // Wall time per package, for the nightly time budget (one job, 120 minutes): which package sets the run's length.
  const times = timings(results)
  const runSpan = span(results)
  if (times.length > 0 && runSpan !== undefined) {
    out.push("", "## Time per package", "", "Wall time of each package's live tests, in minutes. Vitest runs as many test files at a time as the runner has CPUs, less one (its default), so the run lasts at least the slowest package and at least its share of their total; a slow package also delays the ones queued behind it.", "")
    out.push(`Run span: ${runSpan.toFixed(1)} minutes, from the first live test file's start to the last one's end; compare this with the job's 120-minute limit.`, "")
    out.push("| Package | Minutes |", "| --- | --- |", ...times.map((t) => `| ${t.package} | ${t.minutes.toFixed(1)} |`))
  }
  return { markdown: out.join("\n"), passed }
}

/**
 * What the live-check issue compares between runs to decide whether to comment: each failed test, and each
 * watch with its verdict (the group it is listed under), without its counts, so a watch that turns from
 * "could not judge" to "due" notifies while counts that move night to night do not. Watches are left out
 * when `withWatches` is false: an issue opened before the summary had them.
 */
export const changeKey = (markdown: string, withWatches = true, withGroups = withWatches): string => {
  const lines = markdown.split("\n")
  const keyed = lines.reduce<{ section: string; group: string; out: Array<string> }>((state, line) => {
    if (line.startsWith("## ")) return { ...state, section: line, group: "" }
    if (line.startsWith("### ")) return { ...state, group: line }
    if (!line.startsWith("- ")) return state
    if (state.section === "## Failed") {
      state.out.push(withGroups && state.group.startsWith("### Due") ? `due ${line}` : withGroups && state.group.startsWith("### Refused") ? `refused ${line}` : line)
    }
    if (withWatches && state.section === "## Publication watches") state.out.push(`${state.group} ${line.replace(/ \(\d+ of \d+ homes judged[^)]*\)$/, "")}`)
    return state
  }, { section: "", group: "", out: [] })
  // Sorted: the order a run lists its failures in (due first since they were split) is no change.
  return [...new Set(keyed.out)].sort().join("\n")
}

/** Only the previous run number can carry over from the editable issue body. */
export const maintenanceSnapshot = (before: string, summary: string, run: string, seed?: number, samples?: number) => {
  const keys = changeKey(summary, false, true)
  const first = new Map<string, string>()
  for (const match of before.matchAll(/^\| (\d{1,20}) \| ((?:Due|Failing|Refused) \| .+) \|$/gm)) {
    if (match[1] && match[2]) first.set(match[2], match[1])
  }
  const tasks = keys.split("\n").filter(Boolean).map((key) => {
    const verdict = key.startsWith("due ") ? "Due" : key.startsWith("refused ") ? "Refused" : "Failing"
    const label = key.replace(/^(due |refused )?- /, "").replaceAll("|", " / ")
    const id = `${verdict} | ${label}`
    const split = label.indexOf(": ")
    const pkg = label.slice(0, split)
    const check = split < 0 ? label : label.slice(split + 2)
    return { id, firstRun: first.get(id) ?? run, verdict, package: split > 0 && /^[a-z0-9-]+$/.test(pkg) ? pkg : null, check }
  })
  const status = summary.startsWith("# Live check: passed\n") ? "passed"
    : summary.startsWith("# Live check: FAILED\n") && tasks.length ? "failed" : "incomplete"
  return { version: 1, run, status, seed, samples, tasks }
}

export const maintenanceTasks = (before: string, summary: string, run: string): string => {
  const { tasks } = maintenanceSnapshot(before, summary, run)
  if (tasks.length === 0 || !/^\d+$/.test(run)) return ""
  const rows = tasks.map(({ firstRun, id }) => `| ${firstRun} | ${id} |`)
  const appendix = [
    "", "## Maintenance tasks", "", `Latest run: ${run}. First run tracks consecutive reports of the same check and verdict.`, "",
    "For Due, verify the trigger against the provider's VERIFICATION.md before changing coverage. A watch cannot admit a municipality.",
    "For Failing, replay the check with the seed above and compare the collector's answer. Add a failing regression test before fixing a defect.",
    "For Refused, do not replay: PDOK refused the runner's draws. Wait until PDOK answers again, and never draw around a refusal.",
    "Follow AGENTS.md and .github/live-check.md. Keep the existing verification rules and confirm the affected check passes.", "",
    "| First run | Verdict | Package and check |", "| --- | --- | --- |", ...rows, ""
  ].join("\n")
  // Leave room for the workflow's run URL and brief in the issue body.
  return summary.length + appendix.length > 65_000 ? "" : appendix
}

/** Whether the failures (or a watch's verdict) changed since the issue's last body; watches count only once that body has them. */
export const failuresChanged = (before: string, after: string): boolean => {
  const withWatches = before.includes("\n## Publication watches")
  // Due and Failing groups tell apart only once the previous body lists them (the "## Per platform" table came with them).
  const withGroups = before.includes("\n## Per platform")
  return changeKey(before, withWatches, withGroups) !== changeKey(after, withWatches, withGroups)
}

/** Today in Europe/Amsterdam, as the live tests take it (`YYYY-MM-DD`). */
export const today = (): string => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Amsterdam" }).format(new Date())

/** Every readable `NightCounts` file under `dir` (one folder per night), or none. */
export const loadNights = (dir: string | undefined): ReadonlyArray<NightCounts> => {
  if (dir === undefined || dir === "" || !existsSync(dir)) return []
  const files = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".json")).map((f) => join(dir, f))
  return files.flatMap((file) => {
    try {
      const night = readNight(JSON.parse(readFileSync(file, "utf8")))
      return night === undefined ? [] : [night]
    } catch {
      return []
    }
  })
}

if (import.meta.main && ["--tasks", "--tasks-json", "--changed"].includes(process.argv[2] ?? "")) {
  const [before = "", after = ""] = process.argv.slice(3).map((path) => (existsSync(path) ? readFileSync(path, "utf8") : ""))
  const run = process.env["GITHUB_RUN_ID"] ?? ""
  if (process.argv[2] === "--tasks-json") {
    const seed = Option.getOrUndefined(LiveSample.parseSeed(process.env["KLIKO_LIVE_SEED"] ?? ""))
    const samples = Option.getOrUndefined(LiveSample.parseSeed(process.env["KLIKO_LIVE_SAMPLES"] ?? ""))
    console.log(JSON.stringify(maintenanceSnapshot(before, after, run, seed, samples)))
  } else if (process.argv[2] === "--tasks") console.log(maintenanceTasks(before, after, run))
  else console.log(failuresChanged(before, after) ? "changed" : "same")
} else if (import.meta.main) {
  const [resultsPath = "live-results.json", reportPath = "live-report.jsonl"] = process.argv.slice(2)
  const results: Results = existsSync(resultsPath) ? JSON.parse(readFileSync(resultsPath, "utf8")) : {}
  const { reports, unreadable } = readReports(existsSync(reportPath) ? readFileSync(reportPath, "utf8") : "")
  const seed = Option.getOrUndefined(LiveSample.parseSeed(process.env["KLIKO_LIVE_SEED"] ?? ""))
  // The last nights' counts (the workflow's `live-counts` artifacts), one JSON file each, in any folder under
  // KLIKO_LIVE_BASELINE. Missing, unreadable or of another version: left out, never a failure.
  const nights = loadNights(process.env["KLIKO_LIVE_BASELINE"])
  const run = { ...results, vitestExit: Number(process.env["KLIKO_VITEST_EXIT"] ?? 0), unreadableReports: unreadable }
  const summary = summarise(run, reports, seed, Option.getOrElse(LiveSample.parseSeed(process.env["KLIKO_LIVE_SAMPLES"] ?? ""), () => 4), nights)
  // Tonight's counts, scrubbed, for the next nights' baseline: only what the summary prints.
  const countsPath = process.env["KLIKO_LIVE_COUNTS"]
  if (countsPath !== undefined && countsPath !== "") writeFileSync(countsPath, `${JSON.stringify(nightCounts(reports, scrub, barOn(today())))}\n`)
  console.log(summary.markdown)
  process.exit(summary.passed ? 0 : 1)
}
