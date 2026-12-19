import { assert, describe, it } from "@effect/vitest"
import { readFileSync } from "node:fs"

/** The part of the live test's source from `marker` up to the next top-level declaration. */
const slice = (source: string, marker: string): string => {
  const start = source.indexOf(marker)
  const next = source.slice(start + marker.length).search(/\n(?:const |export const |interface |describe)/)
  return start < 0 ? "" : source.slice(start, next < 0 ? undefined : start + marker.length + next)
}

describe("the live test's wiring of drop-offs", () => {
  // The live test can't run offline, so this pins, in its source, that the oracle's drop-offs come from the
  // page's dated blocks and that the unmapped check judges every name except that home's drop-offs.
  const source = readFileSync(new URL("./live.test.ts", import.meta.url), "utf8")
  const pdfDays = slice(source, "const pdfDays = ")
  const classify = slice(source, "const classify = ")

  it("reads a home's drop-offs from its dated blocks' notes only", () => {
    assert.isNotEmpty(pdfDays, "pdfDays is found")
    assert.include(pdfDays, "dropOffs: oracleDropOffs(dated)")
  })

  it("judges every name Kliko left to the collector except that home's drop-offs", () => {
    assert.isNotEmpty(classify, "classify is found")
    assert.include(classify, "tallies.seen.push(...unmappedToJudge(unknownHere, pdf.dropOffs))")
  })

  it("fills the unmapped tally in one place only", () => {
    assert.strictEqual(source.split("tallies.seen.push(").length - 1, 1)
  })
})
