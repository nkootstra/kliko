/**
 * A unit stratum too small to sample is marked skipped, never passed: the live block can't run offline, so this
 * pins the branch in live.test.ts that decides it (the nightly summary lists the report line apart).
 */
import { assert, describe, it } from "@effect/vitest"
import { readFileSync } from "node:fs"

const source = readFileSync(new URL("./live.test.ts", import.meta.url), "utf8")

describe("a stratum too small to sample", () => {
  it("is reported with its count, then marked skipped through the test's context, and nothing else", () => {
    // Inside the stratum's one deadline (`reportIfStopped`), too few addresses return no tally; outside it, no tally is a skip.
    assert.include(source, "if (LiveSample.tooFew(holds, UNIT_SAMPLES)) return { holds, tally: undefined }")
    const branch = /if \(tally === undefined\) \{\n([\s\S]*?)\n {10}\}/.exec(source)?.[1] ?? ""
    const lines = branch.split("\n").map((line) => line.trim())
    assert.deepStrictEqual(lines, [
      "report({ code: municipality.code, stratum: stratum.name, skipped: \"too few addresses with a postcode\", available: holds })",
      "return yield* Effect.sync(() => ctx.skip(`too few addresses with a postcode (${holds})`))"
    ])
    assert.include(source, "({ stratum, ...target }, ctx) =>", "the stratum test takes vitest's context")
  })
})
