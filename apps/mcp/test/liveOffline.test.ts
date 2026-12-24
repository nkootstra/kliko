/**
 * A package's `live.test.ts` runs whole at night, its offline tests too. The sampler's draws are per test file, and
 * each served municipality's first sample must take its area's first draws, or the documented `-t` rerun at the
 * night's seed draws other homes (`.github/live-check.md`). So no offline test in a `live.test.ts` may draw from PDOK
 * or write a counts line: an offline test that samples belongs in a file of its own (`firstSample.test.ts`).
 * Read from the sources, for every package.
 */
import { assert, describe, it } from "@effect/vitest"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const packages = fileURLToPath(new URL("../../../packages", import.meta.url))

/** Calls that draw from PDOK (and so move an area's draws) or write a counts line. */
const DRAWS_OR_REPORTS = /\b(?:sample|randomAddresses|randomAddress|someAddress|recheckSample|firstSample|report|reportDraws)\s*\(/

/**
 * The top-level blocks of a file that are not gated (no `skipIf` or `runIf`), each from its first line to the next
 * top-level statement (a line that starts with anything but a space or a closing bracket); with the calls in each
 * that draw or report.
 */
export const offlineDraws = (source: string): ReadonlyArray<string> => {
  const lines = source.split("\n")
  return lines.flatMap((line, at) => {
    if (!/^(?:describe|it|test)(?:\.\w+)*\(/.test(line) || /\.(?:skipIf|runIf)\(/.test(line)) return []
    const next = lines.findIndex((l, i) => i > at && /^[^\s})\]]/.test(l))
    const body = lines.slice(at, next < 0 ? lines.length : next)
    return body.flatMap((l, i) => (DRAWS_OR_REPORTS.test(l) ? [`line ${at + i + 1}: ${l.trim()}`] : []))
  })
}

describe("offline tests in a live.test.ts", () => {
  it("never draw from PDOK or write a counts line, in any package", () => {
    const found = readdirSync(packages).flatMap((name) => {
      const file = join(packages, name, "test", "live.test.ts")
      try {
        return offlineDraws(readFileSync(file, "utf8")).map((hit) => `${name}: ${hit}`)
      } catch {
        return []
      }
    })
    assert.deepStrictEqual(found, [])
  })

  it("would catch an offline sample there, and leaves a live one alone", () => {
    const source = [
      `describe("the first sample, offline", () => {`,
      `  it.effect("counts", () => sample(tenant, "9999", 3))`,
      `})`,
      `describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: every served municipality", () => {`,
      `  it.live("Testdorp", () => sample(tenant, "9999", 6))`,
      `})`
    ].join("\n")
    assert.deepStrictEqual(offlineDraws(source), [`line 2: it.effect("counts", () => sample(tenant, "9999", 3))`])
  })
})
