/**
 * The live oracle reads and compares only the window Kliko was asked about
 * (`today` through `to`), on both sides of 1 January: never a month view or a
 * day after `to`, so a year Kliko never asked for cannot fail the comparison.
 */
import { assert, describe, it } from "@effect/vitest"
import { PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import { keptDays, monthsThrough } from "./oracleWindow.ts"

/** The window the live test asks Kliko about. */
const windowFrom = (today: string) => ({ today, to: PlainDate.addDays(PlainDate.PlainDate.make(today), 400) })

const label = ({ y, m }: { readonly y: number; readonly m: number }) => `${y}-${String(m).padStart(2, "0")}`

/** What GSD might list: one day in each of these months, and one far past any window (December 2028). */
const listed = Arr.map(["2026-12-30", "2027-01-05", "2027-06-10", "2027-12-20", "2028-01-10", "2028-03-01", "2028-12-15"], (date) => ({ date }))

describe("the live oracle's window", () => {
  it("on 31 December, reads the months from this December through the month of `to`, and no later", () => {
    const { today, to } = windowFrom("2026-12-31")
    const months = Arr.map(monthsThrough(today, to), label)
    assert.strictEqual(to, "2028-02-04")
    assert.strictEqual(months[0], "2026-12")
    assert.strictEqual(months[months.length - 1], "2028-02")
    assert.strictEqual(months.length, 15)
  })

  it("on 1 January, reads the months through the month of `to`, never the rest of next year", () => {
    const { today, to } = windowFrom("2027-01-01")
    const months = Arr.map(monthsThrough(today, to), label)
    assert.strictEqual(to, "2028-02-05")
    assert.strictEqual(months[0], "2027-01")
    assert.strictEqual(months.length, 14)
    assert.isFalse(Arr.some(months, (m) => m > "2028-02"), "no month view after the month of `to`")
  })

  it("on 31 December, compares the days from today through 31 December of the last year with December days", () => {
    const { today, to } = windowFrom("2026-12-31")
    assert.deepStrictEqual(Arr.map(keptDays(listed, today, to), (d) => d.date), ["2027-01-05", "2027-06-10", "2027-12-20"])
  })

  it("on 1 January, a December after `to` does not move the cut: the days stop at 31 December", () => {
    const { today, to } = windowFrom("2027-01-01")
    assert.deepStrictEqual(Arr.map(keptDays(listed, today, to), (d) => d.date), ["2027-01-05", "2027-06-10", "2027-12-20"])
  })

  it("without a December in the window, keeps every day up to `to`, and none after", () => {
    const today = "2027-01-01"
    const days = Arr.map(["2027-01-05", "2027-03-01", "2027-04-01"], (date) => ({ date }))
    assert.deepStrictEqual(Arr.map(keptDays(days, today, "2027-03-15"), (d) => d.date), ["2027-01-05", "2027-03-01"])
  })
})
