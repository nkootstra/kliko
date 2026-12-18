/**
 * A vitest reporter that fails a run whose `-t` pattern matched no test.
 *
 * vitest matches `-t` against a test's full name: the names of its nested `describe`s joined with
 * " > ". A pattern that matches nothing skips every test, and vitest still exits 0. A seeded live
 * rerun (`.github/live-check.md`) would then look like a pass while it asked nothing. With this
 * reporter such a run prints why and exits 1.
 *
 * It applies only when a `-t` pattern is set. It is listed in the root `vitest.config.ts`. A
 * `--reporter` on the command line replaces the configured reporters, this one included, so a run
 * with `--reporter=json` must check its own test count.
 */
import type { Reporter, TestModule, Vitest } from "vitest/node"

/** How many tests ran to a verdict (passed or failed) in these modules. */
export const testsRun = (modules: ReadonlyArray<TestModule>): number =>
  modules.reduce((n, module) => n + Array.from(module.children.allTests("passed")).length + Array.from(module.children.allTests("failed")).length, 0)

/** The message when a pattern matched nothing, or undefined when the run is fine. */
export const verdict = (pattern: RegExp | undefined, ran: number): string | undefined =>
  pattern === undefined || ran > 0
    ? undefined
    : `-t ${String(pattern)} matched no test, so nothing ran. vitest joins nested describe names with " > ": match the full name (see .github/live-check.md).`

export default class NoMatch implements Reporter {
  private pattern: RegExp | undefined = undefined

  onInit(vitest: Vitest) {
    this.pattern = vitest.config.testNamePattern
  }

  onTestRunEnd(modules: ReadonlyArray<TestModule>) {
    const message = verdict(this.pattern, testsRun(modules))
    if (message === undefined) return
    console.error(`\n${message}\n`)
    process.exitCode = 1
  }
}
