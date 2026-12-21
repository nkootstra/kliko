/**
 * The weekly survey's bookkeeping (survey.ts), offline: it reads every row once and finds every value
 * in what it read, so no value has to be sent back to Amsterdam.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Survey from "./survey.ts"

describe("the weekly survey's pages", () => {
  it("covers every row in Amsterdam's 100 pages, and says so when it cannot", () => {
    assert.strictEqual(Survey.pagesFor(585_055, 10_000), 59)
    assert.strictEqual(Survey.pagesFor(20_000, 10_000), 2)
    assert.strictEqual(Survey.pagesFor(20_001, 10_000), 3)
    assert.strictEqual(Survey.pagesFor(1_000_000, 10_000), 100)
    assert.isString(Survey.pagesFor(1_000_001, 10_000))
  })

  it("a pass is complete only when each row was read once and the table held still", () => {
    assert.deepStrictEqual(Survey.completeness({ atStart: 3, atEnd: 3 }, ["a", "b", "c"]), [])
    assert.deepStrictEqual(Survey.completeness({ atStart: 3, atEnd: 3 }, ["a", "b"]), ["read 2 rows of 3"])
    assert.deepStrictEqual(Survey.completeness({ atStart: 3, atEnd: 3 }, ["a", "b", "b"]), ["1 rows read twice"])
    assert.deepStrictEqual(Survey.completeness({ atStart: 3, atEnd: 4 }, ["a", "b", "c"]), [
      "the table changed during the survey: 3 rows, then 4"
    ])
  })
})

describe("the weekly survey's values", () => {
  const pair = { route: "route", fraction: "fraction" }
  const rows = [
    { id: "1", route: "ROLCONTAIN", fraction: "GFT", notice: null },
    { id: "2", route: "ROLCONTAIN", fraction: "GFT", notice: "Op 1 januari <a href=\"https://example.org/\">kerstbomen</a>." },
    { id: "3", route: "ZAKKENRT", fraction: "Rest", notice: "Op 1 januari <a href=\"https://example.org/\">kerstbomen</a>." },
    { id: "4", route: "ROLCONTAIN", fraction: "Rest", notice: "" }
  ]

  it("finds each value once, with the first row that holds it, markup and all, and never a null", () => {
    const found = Survey.distinctValues(rows, ["route", "notice"], pair)
    assert.deepStrictEqual(found.map((f) => [f.what, f.value, f.row["id"]]), [
      ["route", "ROLCONTAIN", "1"],
      ["route and waste type", "GFT on ROLCONTAIN", "1"],
      ["notice", "Op 1 januari <a href=\"https://example.org/\">kerstbomen</a>.", "2"],
      ["route", "ZAKKENRT", "3"],
      ["route and waste type", "Rest on ZAKKENRT", "3"],
      ["notice", "", "4"],
      ["route and waste type", "Rest on ROLCONTAIN", "4"]
    ])
  })
})
