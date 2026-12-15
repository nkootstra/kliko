/**
 * ISO 8601 week numbers, which Dutch calendars use: weeks start on Monday,
 * and week 1 is the week with the year's first Thursday. A year has 52 or 53
 * weeks; 2026 has 53 (28 December 2026 to 3 January 2027).
 */
import { PlainDate } from "@kliko/core"

/** The Thursday of the date's week: it decides the week's year. */
const thursdayOf = (date: PlainDate.PlainDate): PlainDate.PlainDate => PlainDate.addDays(date, 4 - PlainDate.isoWeekday(date))

/** 28 December, which is always in the year's last ISO week. */
const december28 = (year: number): PlainDate.PlainDate => PlainDate.addDays(PlainDate.lastOfYear(year), -3)

/** The ISO week-year and week number of a date. */
export const weekOf = (date: PlainDate.PlainDate): { readonly year: number; readonly week: number } => {
  const thursday = thursdayOf(date)
  const year = PlainDate.toParts(thursday).year
  return { year, week: Math.floor(PlainDate.daysBetween(PlainDate.firstOfYear(year), thursday) / 7) + 1 }
}

/** How many weeks an ISO week-year has: 52 or 53. 28 December is always in the year's last week. */
export const weeksIn = (year: number): number =>
  weekOf(december28(year)).week

/** The Sunday that ends an ISO week-year. */
export const lastDayOf = (year: number): PlainDate.PlainDate => {
  const dec28 = december28(year)
  return PlainDate.addDays(dec28, 7 - PlainDate.isoWeekday(dec28))
}

/** The Monday that starts an ISO week-year's week. */
export const mondayOf = (year: number, week: number): PlainDate.PlainDate => {
  const jan4 = PlainDate.addDays(PlainDate.firstOfYear(year), 3)
  return PlainDate.addDays(jan4, 1 - PlainDate.isoWeekday(jan4) + (week - 1) * 7)
}
