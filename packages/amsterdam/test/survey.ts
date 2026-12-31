/**
 * The weekly survey's bookkeeping, apart from the network so it can be tested offline.
 *
 * The survey reads every home row of Amsterdam's table once, in numbered pages ordered by `id`, and finds
 * each rule value in what it read. It never sends a value back to Amsterdam: a value echoed as a filter
 * (`field[not]=value`) can be refused by Amsterdam's firewall (a notice with an HTML link drew HTTP 403 on
 * 21 December 2026), and a free-text value is not a safe query parameter.
 */

import type { PlainDate } from "@kliko/core"
import { countPaper, paperCounts } from "./paperSurvey.ts"

/** Amsterdam refuses pages past 100 (see `fromTable` in the live test). */
export const MAX_PAGES = 100

/** How many pages of `size` hold `total` rows, or the problem when Amsterdam would refuse the last of them. */
export const pagesFor = (total: number, size: number): number | string => {
  const pages = Math.ceil(total / size)
  return pages > MAX_PAGES ? `${total} rows need ${pages} pages of ${size}; Amsterdam serves ${MAX_PAGES}` : pages
}

/**
 * What is wrong with a pass that should have read each of `total` rows once: rows left out, read twice, or
 * a table that changed under the pass (its count at the end differs). Empty when every row was read once.
 */
export const completeness = (counted: { readonly atStart: number; readonly atEnd: number }, ids: ReadonlyArray<string>): ReadonlyArray<string> => {
  const distinct = new Set(ids).size
  return [
    ...(counted.atEnd === counted.atStart ? [] : [`the table changed during the survey: ${counted.atStart} rows, then ${counted.atEnd}`]),
    ...(ids.length === counted.atStart ? [] : [`read ${ids.length} rows of ${counted.atStart}`]),
    ...(distinct === ids.length ? [] : [`${ids.length - distinct} rows read twice`])
  ]
}

/** A row as the survey reads it: its fields, each a string or null. */
export type SurveyRow = Readonly<Record<string, unknown>>

/** A value of a surveyed field, with the first row that holds it. */
export interface Found {
  readonly what: string
  readonly value: string
  readonly row: SurveyRow
}

const valueOf = (row: SurveyRow, field: string): string | undefined => {
  const value = row[field]
  return value === null || value === undefined ? undefined : String(value)
}

/**
 * Every value of each field in `fields` (null left out, as `[isnull]=false` did), and every waste type
 * with each route type (`"GFT on ROLCONTAIN"`), each with the first row that holds it, in reading order.
 * Fed a page at a time (`add`), it keeps only each value's first row and the ids read, never every row.
 */
export const distinct = (fields: ReadonlyArray<string>, pair: { readonly route: string; readonly fraction: string }, today: PlainDate.PlainDate) => {
  const paper = paperCounts()
  const found = new Map<string, Found>()
  const ids: Array<string> = []
  const keep = (what: string, value: string, row: SurveyRow) => {
    const key = `${what}\u0000${value}`
    if (!found.has(key)) found.set(key, { what, value, row })
  }
  return {
    paper,
    add: (rows: ReadonlyArray<SurveyRow>): void => {
      for (const row of rows) {
        countPaper(paper, row, today)
        ids.push(String(row["id"]))
        for (const field of fields) {
          const value = valueOf(row, field)
          if (value !== undefined) keep(field, value, row)
        }
        const route = valueOf(row, pair.route)
        const fraction = valueOf(row, pair.fraction)
        if (route !== undefined && fraction !== undefined) keep("route and waste type", `${fraction} on ${route}`, row)
      }
    },
    ids: (): ReadonlyArray<string> => ids,
    values: (): ReadonlyArray<Found> => [...found.values()]
  }
}

/**
 * How long a page may take on average. On 24 December 2026 most pages of 10,000 rows took 2 to 3 s and one about
 * 30 s, and the pass ran out of a fixed 600 s before it reported.
 */
export const SECONDS_PER_PAGE = 15

/** The fewest milliseconds from one page request to the next: never more than about a request a second. */
export const PAGE_SPACING_MS = 1_000

/** The test's own limit: the pass must report before it, cut off or not. */
export const TEST_TIMEOUT_MS = 20 * 60_000

/**
 * How long the pages after the first may take before the pass stops, reports how far it got and fails: a page's
 * average time each, and never closer than a minute to the test's own limit, so the report is always written.
 */
export const budgetMs = (pages: number): number => Math.min(pages * SECONDS_PER_PAGE * 1_000, TEST_TIMEOUT_MS - 60_000)

/** How long to wait before the next page, after one that took `tookMs`. */
export const pauseMs = (tookMs: number): number => Math.max(0, PAGE_SPACING_MS - tookMs)
