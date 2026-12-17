/**
 * The live tests can't run offline, so this pins, in live.test.ts's source, that each sampling test gives its
 * one deadline `sampleLimit(n)` and Vitest's timeout `timeoutFor(n)` for the same `n`: `stopped.test.ts` proves
 * that pair leaves a stopped sample 15 seconds to write its line, which holds only when both use the same size.
 */
import { assert, describe, it } from "@effect/vitest"
import { readFileSync } from "node:fs"

const source = readFileSync(new URL("./live.test.ts", import.meta.url), "utf8")

/** The source of the test whose name is `name`: from its name to the next test. */
const testSource = (name: string) => {
  const start = source.indexOf(name)
  const end = source.indexOf("it.effect", start)
  return start < 0 ? "" : source.slice(start, end < 0 ? undefined : end)
}

const calls = (text: string, fn: string) => Array.from(text.matchAll(new RegExp(`\\b${fn}\\((\\w+)\\)`, "g")), (m) => m[1])

describe("each sampling test's deadline and timeout", () => {
  it.each([
    { name: "\"$collector: $municipality.name\"", size: "SAMPLES" },
    { name: "\"$collector: $municipality.name, $stratum.name\"", size: "UNIT_SAMPLES" }
  ])("$name: sampleLimit($size) once, inside timeoutFor($size)", ({ name, size }) => {
    const text = testSource(name)
    assert.notStrictEqual(text, "", "the test is found")
    assert.deepStrictEqual(calls(text, "sampleLimit"), [size])
    assert.deepStrictEqual(calls(text, "timeoutFor"), [size])
    assert.isBelow(text.indexOf("sampleLimit("), text.indexOf("timeoutFor("), "the deadline is inside the test")
  })
})
