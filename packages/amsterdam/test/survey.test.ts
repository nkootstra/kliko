/**
 * The weekly survey's bookkeeping (survey.ts), offline: it reads every row once and finds every value
 * in what it read, so no value has to be sent back to Amsterdam.
 */
import { assert, describe, it } from "@effect/vitest"
import { readFileSync } from "node:fs"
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

describe("the weekly survey's time", () => {
  it("gives the table's 59 pages a page's average time each, inside the test's own limit with a minute to report", () => {
    assert.strictEqual(Survey.budgetMs(59), 59 * 15_000)
    assert.isBelow(Survey.budgetMs(59) + 60_000, Survey.TEST_TIMEOUT_MS + 1)
    assert.strictEqual(Survey.budgetMs(Survey.MAX_PAGES), Survey.TEST_TIMEOUT_MS - 60_000, "a larger table is cut off before the test's limit")
  })

  it("never asks for the next page sooner than a second after the last one began", () => {
    assert.strictEqual(Survey.pauseMs(200), 800)
    assert.strictEqual(Survey.pauseMs(1_000), 0)
    assert.strictEqual(Survey.pauseMs(29_000), 0)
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
    const survey = Survey.distinct(["route", "notice"], pair)
    survey.add(rows.slice(0, 2))
    survey.add(rows.slice(2))
    assert.deepStrictEqual(survey.ids(), ["1", "2", "3", "4"], "every id read, across pages")
    assert.deepStrictEqual(survey.values().map((f) => [f.what, f.value, f.row["id"]]), [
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

/**
 * The live survey itself (live.test.ts) runs only on Mondays with KLIKO_LIVE: its source is pinned here, so
 * the rules it keeps fail offline when broken.
 */
describe("the live survey's source", () => {
  const source = readFileSync(new URL("./live.test.ts", import.meta.url), "utf8")
  const start = source.indexOf("every rule value in the whole table")
  const end = source.indexOf("Amsterdam's own app still reads the table")
  const survey = source.slice(start, end).replace(/\s+/g, " ")
  const squashed = source.replace(/\s+/g, " ")

  it("is found", () => {
    assert.isAbove(start, -1)
    assert.isAbove(end, start)
  })

  it("asks only for the id and rule fields: never an address field or Waar", () => {
    assert.include(
      squashed,
      'const SURVEY_FIELDS: ReadonlyArray<string> = [ "id", ...Object.keys(RuleRow.fields).filter((field) => !(field in AddressFields) && field !== "afvalwijzerWaar") ]'
    )
    assert.include(survey, '["_fields", SURVEY_FIELDS.join(",")]')
    assert.strictEqual(survey.split("_fields").length - 1, 1, "one _fields, the survey's own")
  })

  it("fails unless every home row was read exactly once", () => {
    assert.include(survey, "assert.deepStrictEqual( Survey.completeness({ atStart, atEnd: atEnd.count }, survey.ids()), [],")
  })

  it("never sends a value back to Amsterdam", () => {
    assert.notInclude(survey, "[not]")
    assert.notInclude(survey, "[like]")
    assert.notInclude(survey, "[in]")
    // The only parameters it sends: the homes filter, the order, the page, its fields and the count.
    assert.include(survey, '...HOMES_WITH_DAYS, ["_sort", "id"], ["_pageSize", String(SURVEY_PAGE_SIZE)], ["page", String(number)], ["_fields", SURVEY_FIELDS.join(",")], ...(count ? [["_count", "true"] as const] : []) ]')
  })
})
