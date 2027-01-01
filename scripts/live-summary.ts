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
  /** The packages `scripts/live-run.ts` was asked to run, finished or not. */
  readonly packages?: ReadonlyArray<string>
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

/**
 * A neighbour lookup's verdict as printed: only the closed shapes `neighbourVerdict` (packages/burgerportaal/test/
 * neighbours.ts) builds from `Upstream.toUnavailable`'s fixed details, such as "found", "CollectorUnavailable" or
 * "CollectorUnavailable (address: timeout)" or "CollectorUnavailable (switched off: no API key)". Anything else, which could hold an address, is "other".
 */
export const neighbourWord = (verdict: unknown): string =>
  typeof verdict === "string" &&
    /^(?:found|error|AmbiguousAddress|InvalidParameters|CollectorUnavailable(?: \((?:[a-z][A-Za-z]*: (?:timeout|network|HTTP [1-5]\d\d|unreadable response)|switched off: no API key)\))?)$/.test(verdict)
    ? verdict
    : "other"

const drawMissCounts = (value: unknown): ReadonlyArray<string> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return []
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) return []
  const labels = ["zeroMatches", "missingCount", "emptyPage", "unusableRow", "decode", "httpClient", "httpServer", "http", "transport"]
  return labels.flatMap((label) => {
    const count: unknown = Object.getOwnPropertyDescriptor(value, label)?.value
    return typeof count === "number" && Number.isSafeInteger(count) && count >= 0 ? [`${label} ${count}`] : []
  })
}

/** Only these labels and non-negative integer counts may reach the public summary. */
const paperSummary = (paper: unknown): Array<string> => {
  if (!paper || typeof paper !== "object" || Array.isArray(paper)) return []
  const prototype = Object.getPrototypeOf(paper)
  if (prototype !== Object.prototype && prototype !== null) return []
  const read = (key: string) => {
    const n: unknown = Object.getOwnPropertyDescriptor(paper, key)?.value
    return typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : undefined
  }
  const rows = read("rows")
  if (rows === undefined) return []
  const lines = [`  - Interval 1 Papier slash rows: ${rows} (rows only, no publication verdict)`]
  if (rows === 0) return lines
  for (const [label, ...keys] of [
    ["Syntax", "bare", "stated", "otherSyntax", "nonstandardSpacing"],
    ["Stated year", "statedStale", "statedCurrent", "statedNext", "statedLater"],
    ["Weekday fit without year", "fitPrevious", "fitCurrent", "fitNext", "ambiguous"],
    ["Checks", "invalid", "unordered", "weekdayUnknown", "weekdayMismatch", "allPast"],
    ["28-day cycle", "complete", "short", "irregular", "cycleUnknown"],
    ["Route start", "anchorMatch", "anchorMismatch", "anchorUnknown"],
    ["Notice", "noticeAbsent", "noticeOverlap", "noticeClear", "noticeUnknown"]
  ]) {
    const parts = keys.flatMap((key) => {
      const n = read(key)
      return n === undefined ? [] : [`${key} ${n}`]
    })
    if (parts.length) lines.push(`    - ${label}: ${parts.join(", ")}`)
  }
  return lines
}

/** A neighbour check's slowest lookup (its `ms`, whole milliseconds), as fixed words; nothing when `ms` holds no such number. */
const slowest = (ms: unknown): ReadonlyArray<string> => {
  const taken = (Array.isArray(ms) ? ms : []).filter((n): n is number => Number.isInteger(n) && n >= 0)
  return taken.length === 0 ? [] : [`slowest lookup ${Math.max(...taken)} ms`]
}

/** The check a package's line names when the package did not finish, or ran no live test: nothing is known about its other checks. */
export const DID_NOT_FINISH = "its live tests did not finish"
export const NONE_RAN = "none of its live tests ran"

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
      out.push("### Did not finish: stopped at the time limit, or crashed; nothing is known about its municipalities", "", ...unfinished.map((name) => `- ${name}: ${DID_NOT_FINISH}`), "")
    }
    if (noneRan.length > 0) {
      out.push("### No live test ran: skipped, or the file failed to load; nothing is known about its municipalities", "", ...noneRan.map((name) => `- ${name}: ${NONE_RAN}`), "")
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
  const beyondGrid = reports.filter((r) =>
    r["entry"] === "irado" && typeof r["unverifiedPairs"] === "number" &&
    Number.isSafeInteger(r["unverifiedPairs"]) && r["unverifiedPairs"] > 0
  )
  if (beyondGrid.length > 0) {
    out.push("## Irado pickups beyond the website calendar", "",
      ...beyondGrid.map((r) =>
        `- CBS ${String(r["code"] ?? "")}: ${count(r, "unverifiedPairs")} unverified day and stream pairs${r["stratum"] === "units with an addition" ? " (units with an addition)" : ""}`),
      "")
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
      // verdicts: a neighbour check's lookups that were not refused (fixed words only, `neighbourWord`), with its
      // slowest lookup, so a timeout and a found address read apart.
      const failures = [
        ...["failed", "flaky", "differentDays"].flatMap((k) => (Array.isArray(r[k]) ? r[k] : []).map((f) => scrub(String(f)))),
        ...(Array.isArray(r["verdicts"]) && r["verdicts"].length > 0 ? [...r["verdicts"].map(neighbourWord), ...slowest(r["ms"])] : []),
        ...(r["tried"] === 0 ? drawMissCounts(r["drawMisses"]) : [])
      ].join(", ")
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
    for (const r of weekly.filter((r) => r["stratum"] === "weekly survey")) {
      out.push(r["incomplete"] === true
        ? `- Whole-table survey: cut off after ${count(r, "pagesRead")} of ${count(r, "pages")} pages (${count(r, "rows")} rows read); no rule value was judged.`
        : `- Whole-table survey: ${count(r, "values")} rule values read.`)
      if (r["incomplete"] !== true) out.push(...paperSummary(r["paper"]))
      // Values whose example row is Amsterdam's Christmas-tree notice: due, not judged, until the notice's end (the
      // test's own fixed date), so a new weekday or frequency value on those rows is not judged until then.
      const until = typeof r["treeNoticeUntil"] === "string" && /^\d{4}-\d{2}-\d{2}$/.test(r["treeNoticeUntil"]) ? r["treeNoticeUntil"] : "its end"
      if (typeof r["treeNoticeValues"] === "number" && r["treeNoticeValues"] > 0) out.push(`  - Christmas-tree notice (due until ${until}): ${r["treeNoticeValues"]} values`)
    }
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

/** One open maintenance task in the `live-tasks` snapshot (`.github/live-check.md`, "Maintenance snapshot"). */
export interface MaintenanceTask {
  readonly id: string
  readonly firstRun: string
  readonly verdict: string
  readonly package: string | null
  readonly check: string
  /** Whether this run judged the check. False: its package did not finish or ran no live test, or the run wrote no summary. */
  readonly rechecked: boolean
  /** The last run that judged the check and found it failing; this run when `rechecked`. */
  readonly lastRechecked: string
  /** The `-t` pattern that reruns the check alone (`rerunPattern`), or null: none was printed, or it could not be told apart. */
  readonly rerun: string | null
  /** The package's README and VERIFICATION, from its name alone; null without a valid package. */
  readonly docs: { readonly readme: string; readonly verification: string } | null
  /**
   * The seed and sample size of the `lastRechecked` run, which `rerun` needs to draw the same homes; left out when not
   * known. A carried task's differ from the snapshot's own, which are tonight's.
   */
  readonly seed?: number
  readonly samples?: number
}

/** An earlier completed run, newest first, and its `live-tasks.json` as downloaded (undefined: no artifact). */
export interface PriorRun {
  readonly run: string
  readonly text: string | undefined
  /** GitHub lists no live live-tasks artifact for the run (none was uploaded, or it expired): passed over, no problem. */
  readonly absent?: boolean
}

/**
 * Where the open tasks before this run came from: the newest snapshot read (`run`), whether every task open before
 * this run is known (`complete`: no newer run skipped, and a complete record reached), and each earlier run whose
 * snapshot could not be used, newest first.
 * `unlisted`: the earlier runs could not be listed at all. Never read as "no tasks".
 * `absent`: a run newer than the snapshot read kept no snapshot (none uploaded, or expired), so a task it opened may
 * be missing. Absent runs with no snapshot read at all are not problems: there is nothing earlier to know.
 */
export interface PreviousSnapshot {
  readonly run: string | null
  readonly complete: boolean
  readonly problems: ReadonlyArray<{ readonly run: string | null; readonly problem: "missing" | "unreadable" | "unlisted" | "absent" }>
}

const RUN = /^\d{1,20}$/

/** A task's `seed` and `samples`, each only when known. */
const draw = (seed: number | undefined, samples: number | undefined) => ({
  ...(seed === undefined ? {} : { seed }),
  ...(samples === undefined ? {} : { samples })
})
const PACKAGE = /^[a-z0-9-]+$/

/** A task's fields from its verdict and scrubbed label (`<package>: <check>`); a label that names no valid package gets `null`. */
const taskFields = (verdict: string, rawLabel: string) => {
  // The package is checked as it is (`rd4` keeps its digit); the check is scrubbed again, whatever it came from, so no
  // digit run or postcode reaches the issue or the artifact. A label without a valid package is scrubbed whole.
  const clean = (text: string) => scrub(text).replaceAll("|", " / ").replace(/[\r\n]+/g, " ")
  const split = rawLabel.indexOf(": ")
  const pkg = rawLabel.slice(0, split)
  if (split <= 0 || !PACKAGE.test(pkg)) {
    const label = clean(rawLabel)
    return { id: `${verdict} | ${label}`, verdict, package: null, check: label, docs: null }
  }
  const check = clean(rawLabel.slice(split + 2))
  const docs = { readme: `packages/${pkg}/README.md`, verification: `packages/${pkg}/VERIFICATION.md` }
  return { id: `${verdict} | ${pkg}: ${check}`, verdict, package: pkg, check, docs }
}

/**
 * A pattern as `rerunPattern` writes it, safe inside a shell's double quotes: no digit, `$`, backtick, `"`, `!` or line
 * break, and a backslash only before a regex character it escapes, or in `\d+`.
 */
const RERUN = /^(?:[^\\$`"!\d\r\n]|\\[.*+?^{}()|[\]d])+$/

/** The summary's "Rerun one failing test" commands: each one's package and `-t` pattern. */
const rerunCommands = (summary: string) =>
  Array.from(summary.matchAll(/^KLIKO_LIVE=1 .* --project ([a-z0-9-]+) \S+ -t "([^"\n]*)"$/gm), (m) => ({ pkg: m[1] ?? "", pattern: m[2] ?? "" }))
    .filter(({ pattern }) => RERUN.test(pattern))

/**
 * The one pattern that reruns this check: a command of its package whose pattern, its " > " read as the space vitest
 * joins a full name with, matches the scrubbed name (a masked number read as one digit). Null when none does, or more.
 */
const rerunOf = (task: Pick<MaintenanceTask, "package" | "check">, commands: ReturnType<typeof rerunCommands>): string | null => {
  const name = task.check.replace(/#/g, "0")
  const found = [...new Set(commands.filter(({ pkg, pattern }) => pkg === task.package && new RegExp(`^${pattern.replaceAll(" > ", " ")}$`).test(name)).map((c) => c.pattern))]
  return found.length === 1 ? found[0] ?? null : null
}

const PriorTask = Schema.Struct({
  id: Schema.String,
  firstRun: Schema.String,
  verdict: Schema.String,
  package: Schema.NullOr(Schema.String),
  check: Schema.String,
  rechecked: Schema.optionalKey(Schema.Boolean),
  lastRechecked: Schema.optionalKey(Schema.String),
  rerun: Schema.optionalKey(Schema.NullOr(Schema.String)),
  seed: Schema.optionalKey(Schema.Number),
  samples: Schema.optionalKey(Schema.Number)
})
const PriorSnapshot = Schema.Struct({
  version: Schema.Literal(1),
  run: Schema.String,
  status: Schema.String,
  seed: Schema.optionalKey(Schema.Number),
  samples: Schema.optionalKey(Schema.Number),
  tasks: Schema.Array(PriorTask),
  previous: Schema.optionalKey(Schema.Struct({
    complete: Schema.Boolean,
    run: Schema.optionalKey(Schema.NullOr(Schema.String)),
    problems: Schema.optionalKey(Schema.Array(Schema.Struct({ run: Schema.NullOr(Schema.String) })))
  }))
})
/**
 * What a snapshot that records `previous` knew of the runs before it: the snapshot it read (`run`) and the runs it could
 * not read (`gaps`), or `gaps` undefined when it could know none of them (the earlier runs could not be listed).
 */
type Known = { readonly run: string | null; readonly gaps: ReadonlySet<string> | undefined }
type Prior = { readonly run: string; readonly status: string; readonly complete: boolean; readonly tasks: ReadonlyArray<MaintenanceTask>; readonly known?: Known }

/** An earlier snapshot as data: decoded, every label rebuilt and scrubbed, every run number checked. Any bad part: unreadable as a whole. */
const readPrior = (text: string): Prior | undefined => {
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    return undefined
  }
  const decoded = Option.getOrUndefined(Schema.decodeUnknownOption(PriorSnapshot)(json))
  if (decoded === undefined || !RUN.test(decoded.run)) return undefined
  const tasks: Array<MaintenanceTask> = []
  for (const task of decoded.tasks) {
    const lastRechecked = task.lastRechecked ?? decoded.run
    const rerun = task.rerun ?? null
    if (!/^[A-Z][a-z]{1,30}$/.test(task.verdict) || !task.id.startsWith(`${task.verdict} | `) || !RUN.test(task.firstRun) || !RUN.test(lastRechecked)) return undefined
    if (rerun !== null && !RERUN.test(rerun)) return undefined
    // The draw its rerun needs: its own, or, written before tasks kept one, the snapshot's when it was judged in that run.
    const seed = task.seed ?? (lastRechecked === decoded.run ? decoded.seed : undefined)
    const samples = task.samples ?? (lastRechecked === decoded.run ? decoded.samples : undefined)
    if (![seed, samples].every((n) => n === undefined || (Number.isInteger(n) && n >= 1))) return undefined
    // A task written before carry-over was always judged in its own run.
    tasks.push({
      ...taskFields(task.verdict, task.id.slice(task.verdict.length + 3)),
      firstRun: task.firstRun,
      rechecked: task.rechecked ?? true,
      lastRechecked,
      rerun,
      ...draw(seed, samples)
    })
  }
  // A snapshot that records `previous` is complete only when it knew every task open before it: a failing run judges
  // only the tests that ran, not the ones it skipped. One from before `previous` never is, whatever its status: that
  // writer carried no task over, so it lists only the checks its run judged, and the walk reads past it.
  const complete = decoded.previous?.complete === true
  if (decoded.previous === undefined) return { run: decoded.run, status: decoded.status, complete, tasks }
  const { run = null, problems } = decoded.previous
  const gaps = problems === undefined || problems.some((p) => p.run === null) ? undefined : new Set(problems.map((p) => p.run ?? ""))
  return { run: decoded.run, status: decoded.status, complete, tasks, known: { run, gaps } }
}

/** Which earlier tasks an older snapshot did not judge (it keeps no results): its named packages', or all when it named none. */
const notJudged = (tasks: ReadonlyArray<Pick<MaintenanceTask, "package" | "check">>, judgedAny: boolean): KeepOpen => {
  const named = new Set(tasks.filter((t) => t.package !== null && (t.check === DID_NOT_FINISH || t.check === NONE_RAN)).map((t) => t.package ?? ""))
  return !judgedAny || named.size === 0 ? () => true : (task) => task.package !== null && named.has(task.package)
}

/** Whether an earlier task that did not fail tonight stays open, not rechecked. */
type KeepOpen = (task: Pick<MaintenanceTask, "package" | "check" | "verdict">) => boolean

/**
 * From tonight's results (vitest's, as `scripts/live-run.ts` merges them): an earlier task drops out only when a live
 * test of its package with its scrubbed name passed (or failed, under another verdict, which is a task of its own), or
 * when its package's live files all loaded and none has that name any more. A skipped test (a weekly check on another
 * day, `ctx.skip`, a failed `beforeAll`), a package that did not finish, a file that failed to load, a package with no
 * results at all, and missing results keep it. A "did not finish" or "no live test ran" line is reported afresh while
 * it holds, so it drops when not. A task no test can carry any more drops too: its package was not asked for tonight
 * (`packages`, from `scripts/live-run.ts`), or its label names no valid package.
 */
export const keepOpen = (results: Results | undefined): KeepOpen => {
  if (results === undefined) return () => true
  const unfinished = new Set(results.unfinished ?? [])
  const asked = results.packages === undefined ? undefined : new Set(results.packages)
  const statuses = new Map<string, Set<string>>()
  const loaded = new Map<string, boolean>()
  for (const file of (results.testResults ?? []).filter((f) => f.name.endsWith("live.test.ts"))) {
    const pkg = packageOf(file)
    loaded.set(pkg, (loaded.get(pkg) ?? true) && file.assertionResults.length > 0)
    for (const assertion of file.assertionResults.filter(isLiveTest)) {
      const { check } = taskFields("Failing", `${pkg}: ${assertion.fullName}`)
      const key = `${pkg}\n${check}`
      statuses.set(key, (statuses.get(key) ?? new Set<string>()).add(assertion.status))
    }
  }
  return (task) => {
    if (task.check === DID_NOT_FINISH || task.check === NONE_RAN) return false
    if (task.package === null) return false
    // Every live package runs each night. A future package filter must not drop the other packages' tasks: a package
    // left out on purpose is not a package that no longer exists.
    if (asked !== undefined && !asked.has(task.package)) return false
    // A Refused line ends in PDOK's status (`(HTTP 429)`), which the test's own name lacks.
    const check = task.verdict === "Refused" ? task.check.replace(/ \(HTTP [1-5]\d\d\)$/, "") : task.check
    const seen = statuses.get(`${task.package}\n${check}`)
    if (seen === undefined) return unfinished.has(task.package) || loaded.get(task.package) !== true
    return !seen.has("passed") && !seen.has("failed")
  }
}

/**
 * This run's open tasks: the checks it reported failing, each keeping the first run of an earlier task with its ID,
 * and every earlier task it did not judge, carried over as not rechecked with its first and last rechecked runs.
 * An earlier task of a package that ran drops out: its check passed or no longer exists.
 */
const carryOver = (
  judged: ReadonlyArray<Omit<MaintenanceTask, "firstRun" | "rechecked" | "lastRechecked">>,
  keep: KeepOpen,
  before: ReadonlyArray<MaintenanceTask>,
  run: string
): ReadonlyArray<MaintenanceTask> => {
  const earlier = new Map(before.map((task) => [task.id, task]))
  const ids = new Set(judged.map((task) => task.id))
  const now = judged.map((task) => ({ ...task, firstRun: earlier.get(task.id)?.firstRun ?? run, rechecked: true, lastRechecked: run }))
  const carried = before.filter((task) => !ids.has(task.id) && keep(task))
    .map((task) => ({ ...task, rechecked: false }))
  return [...now, ...carried].sort(byId)
}

const byId = (a: Pick<MaintenanceTask, "id">, b: Pick<MaintenanceTask, "id">) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/**
 * The tasks a snapshot that records `previous` could not know, from the older runs as they read now: the tasks of the
 * runs it could not read, less those of the snapshot it read, which it knew and settled. Every older task when it
 * could list none of the earlier runs.
 * A known limit, accepted, not an oversight: a check an unread run held (under any verdict) that has passed since comes
 * back as open, not rechecked, once that run's snapshot reads, also when the snapshot read is gone by then. It errs
 * only towards open, until the check's test runs again.
 */
const unknownTo = (known: Known, older: ReadonlyArray<PriorRun>, olderTasks: ReadonlyArray<MaintenanceTask>): ReadonlyArray<MaintenanceTask> => {
  const { gaps } = known
  if (gaps === undefined) return olderTasks
  const read = (run: string | null) => {
    const text = older.find((prior) => prior.run === run)?.text
    return text === undefined ? [] : readPrior(text)?.tasks ?? []
  }
  const settled = new Set(read(known.run).map((task) => task.id))
  return [...gaps].flatMap(read).filter((task) => !settled.has(task.id))
}

/**
 * The tasks open before this run, from the earlier runs' snapshots (newest first): the newest readable one, and
 * when that one is incomplete without a complete record under it, the older ones it then carries from (`below`).
 * An incomplete chain that reaches the end of the runs listed counts as complete when nothing in it failed to read:
 * what is older is out of reach, so a gap ends once its run leaves the window the workflow reads.
 */
export const openBefore = (priors: ReadonlyArray<PriorRun> | undefined, below = false): { readonly tasks: ReadonlyArray<MaintenanceTask>; readonly previous: PreviousSnapshot } => {
  if (priors === undefined) return { tasks: [], previous: { run: null, complete: false, problems: [{ run: null, problem: "unlisted" }] } }
  const problems: Array<PreviousSnapshot["problems"][number]> = []
  for (const [index, { run, text, absent }] of priors.entries()) {
    // A run that kept no snapshot (none uploaded, or expired): what it opened is unknown if an older snapshot is read.
    if (text === undefined && absent === true) {
      if (RUN.test(run)) problems.push({ run, problem: "absent" })
      continue
    }
    const prior = text === undefined ? undefined : readPrior(text)
    if (prior === undefined) {
      problems.push({ run: RUN.test(run) ? run : null, problem: text === undefined ? "missing" : "unreadable" })
      continue
    }
    // A newer run skipped: a task it opened, of a package that did not run since, may be missing.
    if (prior.complete) return { tasks: prior.tasks, previous: { run: prior.run, complete: problems.length === 0, problems } }
    const older = openBefore(priors.slice(index + 1), true)
    const previous: PreviousSnapshot = { run: prior.run, complete: problems.length === 0 && older.previous.complete, problems: [...problems, ...older.previous.problems] }
    // Incomplete, and it records what it read: its own list stands in full (it judged what it knew with real results);
    // the older runs add only what it could not know. A check only an unread run had stays open even if this run
    // passed it, since its snapshot looks the same either way.
    if (prior.known !== undefined) {
      // Newest first: a task two unread runs hold comes from the newer one.
      const tasks = new Map(prior.tasks.map((task) => [task.id, task]))
      for (const task of unknownTo(prior.known, priors.slice(index + 1), older.tasks)) if (!tasks.has(task.id)) tasks.set(task.id, task)
      return { tasks: [...tasks.values()].sort(byId), previous }
    }
    // Incomplete, from before `previous`, and nothing complete under it: its judged checks, and what it did not judge
    // from the runs before it. Its own carried tasks stand beside the older runs' (they may hold what those no longer
    // do); its judged checks keep the first runs it gave them.
    const judged = prior.tasks.filter((task) => task.rechecked)
    const own = new Map(prior.tasks.map((task) => [task.id, task]))
    const before = [...older.tasks.filter((task) => !own.has(task.id)), ...prior.tasks.filter((task) => !task.rechecked)]
    const tasks = carryOver(judged, notJudged(judged, judged.length > 0), before, prior.run)
      .map((task) => (task.rechecked ? { ...task, firstRun: own.get(task.id)?.firstRun ?? task.firstRun } : task))
    return { tasks, previous }
  }
  // No complete record within the runs listed: what is older is out of reach, so only a snapshot that exists and could
  // not be read leaves the earlier tasks unknown. No earlier snapshot at all, or only expired ones: known to be none.
  // Below an incomplete snapshot that was read, a run without one is still a gap in what that snapshot knew.
  const kept = below ? problems : problems.filter((p) => p.problem !== "absent")
  return { tasks: [], previous: { run: null, complete: kept.length === 0, problems: kept } }
}

/**
 * The maintenance snapshot (`live-tasks.json`). First runs and the tasks this run did not judge come from the earlier
 * runs' snapshots (`openBefore`), never from the editable issue body.
 */
export const maintenanceSnapshot = (
  summary: string,
  run: string,
  priors?: ReadonlyArray<PriorRun>,
  seed?: number,
  samples?: number,
  results?: Results,
  /** The open live-check issue, null when none is open; undefined when it could not be asked: the key is left out. */
  issue?: number | null
) => {
  const written = /^# Live check: (passed|FAILED|FAILED \(incomplete\))\n/.exec(summary)
  const keys = written === null ? "" : changeKey(summary, false, true)
  const commands = rerunCommands(summary)
  const judged = keys.split("\n").filter(Boolean).map((key) => {
    const task = taskFields(key.startsWith("due ") ? "Due" : key.startsWith("refused ") ? "Refused" : "Failing", key.replace(/^(due |refused )?- /, ""))
    return { ...task, rerun: rerunOf(task, commands), ...draw(seed, samples) }
  })
  // Carried over: every task when the run wrote no summary; otherwise as tonight's results show (`keepOpen`).
  const { tasks: before, previous } = openBefore(priors)
  // PDOK refused draws tonight, as summarise placed the refusal: the packages with a Refused task, or every package when
  // it is only in the counts. Their carried tasks lose `rerun` too, as summarise prints no rerun command for them.
  const refused = written !== null && /^### Refused by PDOK:/m.test(summary)
  const refusedPackages = new Set(judged.filter((task) => task.verdict === "Refused").map((task) => task.package))
  const tasks = carryOver(judged, written === null ? () => true : keepOpen(results), before, run)
    .map((task) => (refused && (refusedPackages.size === 0 || refusedPackages.has(task.package)) ? { ...task, rerun: null } : task))
  // A passing run that left an earlier task unrechecked proves nothing about it: incomplete, so the issue stays open
  // (the run itself stays green).
  // A passing run that left an earlier task unrechecked, or could not read the earlier tasks, proves nothing about them.
  const status = written?.[1] === "passed" ? (tasks.length === 0 && previous.complete ? "passed" : "incomplete")
    : written?.[1] === "FAILED" && judged.length > 0 ? "failed" : "incomplete"
  return { version: 1, run, status, seed, samples, ...(issue === undefined ? {} : { issue }), previous, tasks }
}

export const maintenanceTasks = (summary: string, run: string, priors?: ReadonlyArray<PriorRun>, results?: Results): string => {
  const { tasks, previous } = maintenanceSnapshot(summary, run, priors, undefined, undefined, results)
  if ((tasks.length === 0 && previous.complete) || !RUN.test(run)) return ""
  const rows = tasks.map(({ firstRun, id, rechecked, lastRechecked }) => `| ${firstRun} | ${id} | ${rechecked ? `yes, in ${lastRechecked}` : `no, last in ${lastRechecked}`} |`)
  const appendix = [
    "", "## Maintenance tasks", "", `Latest run: ${run}. First run tracks consecutive reports of the same check and verdict. A check this run did not judge (skipped, its package did not finish or ran no live test, or the run wrote no summary) stays open, not rechecked.`, "",
    ...(previous.complete ? [] : [`${previousProblem(previous)} First runs may restart here, and a task of a package that did not run tonight may be missing.`, ""]),
    "For Due, verify the trigger against the provider's VERIFICATION.md before changing coverage. A watch cannot admit a municipality.",
    "For Failing, replay the check with the seed above and compare the collector's answer; for a check not rechecked, use the seed of the run it was last rechecked in. Add a failing regression test before fixing a defect.",
    "For Refused, do not replay: PDOK refused the runner's draws. Wait until PDOK answers again, and never draw around a refusal.",
    "Follow AGENTS.md and .github/live-check.md. Keep the existing verification rules and confirm the affected check passes.", "",
    "| First run | Verdict | Package and check | Rechecked |", "| --- | --- | --- | --- |", ...rows, ""
  ].join("\n")
  // Leave room for the workflow's run URL and brief in the issue body.
  return summary.length + appendix.length > 65_000 ? "" : appendix
}

/** One line on why the earlier tasks are not fully known: run numbers and fixed words only. */
export const previousProblem = (previous: PreviousSnapshot): string => {
  const what = previous.problems.map(({ run, problem }) =>
    problem === "unlisted" ? "the earlier runs could not be listed" : problem === "absent" ? `run ${run ?? "?"} kept no snapshot` : `run ${run ?? "?"}'s snapshot is ${problem}`)
  return `The earlier tasks are not fully known: ${what.length > 0 ? what.join("; ") : "no earlier snapshot was found"}${previous.run === null ? "" : ` (read: run ${previous.run})`}.`
}

/** vitest's results as `scripts/live-run.ts` writes them; missing or unreadable: undefined, so every earlier task stays. */
export const readResults = (path: string | undefined): Results | undefined => {
  if (path === undefined || path === "" || !existsSync(path)) return undefined
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"))
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Results) : undefined
  } catch {
    return undefined
  }
}

/** The earlier runs' snapshots as the workflow downloads them: `<dir>/runs` (run IDs, newest first) and `<dir>/<run>/live-tasks.json`. */
export const loadPriors = (dir: string | undefined): ReadonlyArray<PriorRun> | undefined => {
  const list = dir === undefined || dir === "" ? "" : join(dir, "runs")
  if (list === "" || !existsSync(list)) return undefined
  return readFileSync(list, "utf8").split("\n").map((line) => line.trim()).filter((run) => RUN.test(run)).map((run) => {
    const file = join(dir ?? "", run, "live-tasks.json")
    // `none`: the workflow found no unexpired live-tasks artifact for the run.
    return { run, text: existsSync(file) ? readFileSync(file, "utf8") : undefined, absent: existsSync(join(dir ?? "", run, "none")) }
  })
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

if (import.meta.main && ["--tasks", "--tasks-json", "--status", "--changed"].includes(process.argv[2] ?? "")) {
  const [first = "", second = ""] = process.argv.slice(3).map((path) => (existsSync(path) ? readFileSync(path, "utf8") : ""))
  const run = process.env["GITHUB_RUN_ID"] ?? ""
  // The earlier runs' snapshots, as the workflow downloads them (KLIKO_LIVE_PREVIOUS): the one source of first runs
  // and of the tasks a run did not judge, for the issue's table and the artifact alike.
  const priors = loadPriors(process.env["KLIKO_LIVE_PREVIOUS"])
  // Tonight's results (`--tasks <summary> <live-results.json>`), to tell a check that passed from one that was skipped.
  const results = readResults(process.argv[4])
  if (process.argv[2] === "--tasks-json") {
    const seed = Option.getOrUndefined(LiveSample.parseSeed(process.env["KLIKO_LIVE_SEED"] ?? ""))
    const samples = Option.getOrUndefined(LiveSample.parseSeed(process.env["KLIKO_LIVE_SAMPLES"] ?? ""))
    // The open live-check issue as the workflow found it: a number, "" for none open, unset when it could not ask.
    const asked = process.env["KLIKO_LIVE_ISSUE"]
    const issue = asked === undefined ? undefined : asked === "" ? null : /^\d{1,10}$/.test(asked) ? Number(asked) : undefined
    const snapshot = maintenanceSnapshot(first, run, priors, seed, samples, results, issue)
    // Reported in the log too: run numbers and fixed words only.
    if (!snapshot.previous.complete) console.error(previousProblem(snapshot.previous))
    console.log(JSON.stringify(snapshot))
  } else if (process.argv[2] === "--tasks") console.log(maintenanceTasks(first, run, priors, results))
  // The snapshot's status alone: the issue closes only on `passed`.
  else if (process.argv[2] === "--status") console.log(maintenanceSnapshot(first, run, priors, undefined, undefined, results).status)
  else console.log(failuresChanged(first, second) ? "changed" : "same")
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
