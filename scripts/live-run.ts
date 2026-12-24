/**
 * Runs the live tests, each package in a Vitest process of its own, and writes
 * their results as one file for `live-summary.ts`. One process for all of them
 * writes its results only at the very end, so a package that stalled past the
 * job's limit cost the results of every other (run 51304589206, 23 December 2026).
 *
 *   bun scripts/live-run.ts <results.json> <minutes> <package> [package...]
 *
 * The packages start in the order given, slowest first, as many at a time as
 * the machine has CPUs, less one (Vitest's own default). A package still
 * running `minutes` after the start is stopped and named as unfinished, which
 * fails the summary. Nothing a test prints is shown: it could quote an address.
 *
 * Exits 1 when a package failed or did not finish.
 */
import { spawn } from "node:child_process"
import { appendFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { availableParallelism, constants, tmpdir } from "node:os"
import { join } from "node:path"
import type { Results } from "./live-summary.ts"

/** One package's run: its Vitest results, or none when it was stopped or wrote none. */
export interface PackageRun {
  readonly package: string
  readonly results: Results | undefined
  /** Vitest's exit code: 1 with passing results when an error was thrown outside any test. */
  readonly exit?: number
}

/** The packages' results as one, with the packages that have none named in `unfinished`. */
export const merge = (runs: ReadonlyArray<PackageRun>): Results => {
  const finished = runs.flatMap((run) => (run.results === undefined ? [] : [run.results]))
  const sum = (count: (results: Results) => number | undefined) => finished.reduce((n, results) => n + (count(results) ?? 0), 0)
  return {
    testResults: finished.flatMap((results) => results.testResults ?? []),
    success: runs.every((run) => run.results !== undefined && run.results.success !== false && (run.exit ?? 0) === 0),
    numFailedTests: sum((results) => results.numFailedTests),
    numFailedTestSuites: sum((results) => results.numFailedTestSuites),
    vitestExit: Math.max(0, ...runs.map((run) => run.exit ?? 0)),
    unfinished: runs.filter((run) => run.results === undefined).map((run) => run.package),
    // Every package asked for, finished or not: a task of a package not among them no longer exists.
    packages: runs.map((run) => run.package)
  }
}

/** Runs one job per item, `width` at a time, in order; the results keep the items' order. */
export const pooled = async <A, B>(items: ReadonlyArray<A>, width: number, job: (item: A) => Promise<B>): Promise<ReadonlyArray<B>> => {
  const results: Array<B> = []
  const queue = items.entries()
  await Promise.all(Array.from({ length: Math.max(1, width) }, async () => {
    for (const [index, item] of queue) results[index] = await job(item)
  }))
  return results
}

/** The process groups of the commands still running, so that a run stopped from outside stops them too. */
const running = new Set<number>()

/** Kills a command's whole process group; one already gone is no error. */
const stopGroup = (pid: number) => {
  try {
    process.kill(-pid, "SIGKILL")
  } catch {
    // Nothing of it was left.
  }
}

/** Runs a command until it ends or `deadline` (milliseconds since the epoch) passes: its exit code, or none when it was stopped, killed or never started. */
export const runUntil = (command: string, args: ReadonlyArray<string>, deadline: number, env = process.env): Promise<number | undefined> => {
  const left = deadline - Date.now()
  if (left <= 0) return Promise.resolve(undefined)
  return new Promise((resolve) => {
    // Its own process group: `bunx` starts Vitest and Vitest its workers, and once stopped none may keep asking upstream.
    const child = spawn(command, args, { stdio: "ignore", detached: true, env })
    if (child.pid !== undefined) running.add(child.pid)
    const timer = setTimeout(() => {
      if (child.pid !== undefined) stopGroup(child.pid)
    }, left)
    const end = (code: number | undefined) => {
      clearTimeout(timer)
      // Also when it ended by itself: a worker or a child it left behind would keep asking upstream, unseen, until the job ends.
      if (child.pid !== undefined) {
        stopGroup(child.pid)
        running.delete(child.pid)
      }
      resolve(code)
    }
    child.on("error", () => end(undefined))
    child.on("exit", (code) => end(code ?? undefined))
  })
}

const readResults = (path: string): Results | undefined => {
  if (!existsSync(path)) return undefined
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Results
  } catch {
    return undefined
  }
}

if (import.meta.main) {
  const [output, minutes, ...packages] = process.argv.slice(2)
  if (output === undefined || !(Number(minutes) > 0) || packages.length === 0) {
    console.error("usage: bun scripts/live-run.ts <results.json> <minutes> <package> [package...]")
    process.exit(2)
  }
  // The packages run in process groups of their own, which a Ctrl-C or a kill of this process never reaches: stop them first.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => {
      for (const pid of running) stopGroup(pid)
      process.exit(128 + constants.signals[signal])
    })
  }
  const report = process.env["KLIKO_LIVE_REPORT"]
  const folder = mkdtempSync(join(tmpdir(), "live-run-"))
  const deadline = Date.now() + Number(minutes) * 60_000
  const runs = await pooled(packages, availableParallelism() - 1, async (name): Promise<PackageRun> => {
    const file = join(folder, `${name}.json`)
    // Its own counts file, added to the run's once it finished: half a package's counts would skew the next nights' baseline.
    const counts = join(folder, `${name}.jsonl`)
    const exit = await runUntil("bunx", ["vitest", "run", "test/live.test.ts", "--project", name, "--reporter=json", `--outputFile=${file}`], deadline, { ...process.env, KLIKO_LIVE_REPORT: counts })
    const results = exit === undefined ? undefined : readResults(file)
    if (results !== undefined && report !== undefined && existsSync(counts)) {
      // Ended by a line break, so a last line cut off cannot run into the next package's first.
      const text = readFileSync(counts, "utf8")
      appendFileSync(report, text === "" || text.endsWith("\n") ? text : `${text}\n`)
    }
    console.log(`${name}: ${results === undefined ? "did not finish" : "finished"}`)
    return { package: name, results, ...(exit === undefined ? {} : { exit }) }
  })
  const merged = merge(runs)
  writeFileSync(output, JSON.stringify(merged))
  process.exit(merged.success === true ? 0 : 1)
}
