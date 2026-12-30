/** Tree-only homes and the bins of the others (`treeOnly.ts`), offline: the counts and the December rule. */
import { assert, describe, it } from "@effect/vitest"
import { PlainDate } from "@kliko/core"
import { readFileSync } from "node:fs"
import { binYears, countBinYears, decemberWithoutNextYear, TREE_ONLY_WATCH } from "./treeOnly.ts"

const d = (s: string) => PlainDate.PlainDate.make(s)
const DEC_27 = d("2026-12-27")

describe("bin years", () => {
  it("tells a home's bin days apart: left this year, next year, both", () => {
    assert.strictEqual(binYears(DEC_27, [d("2026-12-29")]), "thisYear")
    assert.strictEqual(binYears(DEC_27, [d("2027-01-05"), d("2027-02-02")]), "nextYear")
    assert.strictEqual(binYears(DEC_27, [d("2026-12-29"), d("2027-01-05")]), "both")
    assert.isUndefined(binYears(DEC_27, []))
  })

  it("counts homes with a December day, a next-year day, and both", () => {
    assert.deepStrictEqual(countBinYears(["thisYear", "nextYear", "both", "both", "nextYear"]), { december: 3, nextYear: 4, both: 2 })
  })

  it("in December, a home with a bin day left this year and none next year counts against the run", () => {
    const bins = countBinYears(["both", "thisYear", "nextYear"])
    assert.strictEqual(decemberWithoutNextYear(DEC_27, bins), 1)
    assert.strictEqual(decemberWithoutNextYear(DEC_27, countBinYears(["both", "nextYear"])), 0)
    // In January "this year" is the new year: the rule is December's alone.
    assert.strictEqual(decemberWithoutNextYear(d("2027-01-15"), bins), 0)
  })
})

describe("the live test's wiring", () => {
  const source = readFileSync(new URL("./live.test.ts", import.meta.url), "utf8")

  it("watches Leiden, and fails a watched run on any December home without next year", () => {
    assert.isTrue(TREE_ONLY_WATCH.has("gemeente-leiden"))
    assert.include(source, "if (TREE_ONLY_WATCH.has(target.collector)) {\n    assert.strictEqual(tally.decemberWithoutNextYear, 0,")
  })

  it("counts every home with bin days, after the tree-only homes are set apart, and reports the counts", () => {
    assert.include(source, "if (regular.length === 0) return \"seasonalOnly\" satisfies Outcome\n    const years = binYears(today, Arr.map(regular, (p) => p.date))")
    assert.include(source, "      bins,\n")
    assert.include(source, "      decemberWithoutNextYear: decemberWithoutNextYear(today, bins),")
  })

  it("judges each organisation's unmapped codes by its own list", () => {
    assert.include(source, "Arr.difference(tally.unknownTypes, knownUnmapped(target.collector))")
  })
})
