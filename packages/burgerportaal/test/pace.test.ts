/**
 * The live test's pace, read from its source: 21south's floor is 3 seconds
 * between lookups, so every wait in the live test is `PACE`, and so is the
 * second ask after a failed one. A new wait written as a literal fails here.
 */
import { assert, describe, it } from "@effect/vitest"
import { readFileSync } from "node:fs"

const source = readFileSync(new URL("./live.test.ts", import.meta.url), "utf8")

describe("the live test's pace", () => {
  it("is 3 seconds", () => {
    assert.include(source, `const PACE = "3 seconds"`)
  })

  it("is the only wait: every sleep, delay and retry waits PACE", () => {
    const sleeps = source.match(/Effect\.(sleep|delay)\(([^)]*)\)/g) ?? []
    assert.isAbove(sleeps.length, 0)
    assert.deepStrictEqual(sleeps.filter((s) => !/\(PACE\)$/.test(s)), [])
    // The homes' second ask is in the shared loop (`refusal.ts` `askEach`), which waits the pace it is given.
    const retries = source.match(/(retryFailedOnce|askEach)\([^\n]*\)\)?/g) ?? []
    assert.isAbove(retries.length, 0)
    assert.deepStrictEqual(retries.filter((r) => !r.includes(", PACE)")), [])
  })
})
