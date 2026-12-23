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
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { availableParallelism, tmpdir } from "node:os"
import { join } from "node:path"
import type { Results } from "./live-summary.ts"

/** One package's run: its Vitest results, or none when it was stopped or wrote none. */
export interface PackageRun {
  readonly package: string
  readonly results: Results | undefined
}

/** The packages' results as one, with the packages that have none named in `unfinished`. */
export const merge = (runs: ReadonlyArray<PackageRun>): Results => {
  const finished = runs.flatMap((run) => (run.results === undefined ? [] : [run.results]))
  const sum = (count: (results: Results) => number | undefined) => finished.reduce((n, results) => n + (count(results) ?? 0), 0)
  return {
    testResults: finished.flatMap((results) => results.testResults ?? []),
    success: finished.length === runs.length && finished.every((results) => results.success !== false),
    numFailedTests: sum((results) => results.numFailedTests),
    numFailedTestSuites: sum((results) => results.numFailedTestSuites),
    unfinished: runs.filter((run) => run.results === undefined).map((run) => run.package)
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

/** Runs a command until it ends or `deadline` (milliseconds since the epoch) passes; whether it ended by itself. */
export const runUntil = (command: string, args: ReadonlyArray<string>, deadline: number): Promise<boolean> => {
  const left = deadline - Date.now()
  if (left <= 0) return Promise.resolve(false)
  return new Promise((resolve) => {
    // Its own process group: `bunx` starts Vitest and Vitest its workers, and once stopped none may keep asking upstream.
    const child = spawn(command, args, { stdio: "ignore", detached: true })
    const timer = setTimeout(() => {
      if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL")
    }, left)
    const end = (ended: boolean) => {
      clearTimeout(timer)
      resolve(ended)
    }
    child.on("error", () => end(false))
    child.on("exit", (_code, signal) => end(signal === null))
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
  const folder = mkdtempSync(join(tmpdir(), "live-run-"))
  const deadline = Date.now() + Number(minutes) * 60_000
  const runs = await pooled(packages, availableParallelism() - 1, async (name): Promise<PackageRun> => {
    const file = join(folder, `${name}.json`)
    const ended = await runUntil("bunx", ["vitest", "run", "test/live.test.ts", "--project", name, "--reporter=json", `--outputFile=${file}`], deadline)
    const results = ended ? readResults(file) : undefined
    console.log(`${name}: ${results === undefined ? "did not finish" : "finished"}`)
    return { package: name, results }
  })
  const merged = merge(runs)
  writeFileSync(output, JSON.stringify(merged))
  process.exit(merged.success === true ? 0 : 1)
}
