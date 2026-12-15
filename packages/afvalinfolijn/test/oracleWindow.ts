/**
 * The live oracle's window, apart from its HTTP so it can be tested offline
 * (`oracleWindow.test.ts`): which month views it reads, and which of their days
 * it compares. Test-only; shares nothing with the SDK.
 *
 * The oracle asks only about the window Kliko was asked about, `today`
 * through `to`: the months from today's through `to`'s, and the days in
 * between. Then, as Kliko shows them, only through 31 December of the last
 * year with December days. Walking to December of next year instead would,
 * from 1 January on, read month views of a year Kliko was never asked about.
 *
 * Known limit: the December cut is taken from the months read, so a December
 * GSD lists after `to` is not seen. With `to` 400 days out and GSD's window
 * about a year ahead, GSD lists none.
 */
import * as Arr from "effect/Array"
import * as Option from "effect/Option"
import * as Order from "effect/Order"

export interface Month {
  readonly y: number
  readonly m: number
}

/** Every month from `today`'s through `to`'s (both `YYYY-MM-DD`), in order. */
export const monthsThrough = (today: string, to: string): ReadonlyArray<Month> => {
  const index = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1
  return Arr.map(Arr.range(index(today), index(to)), (i) => ({ y: Math.floor(i / 12), m: (i % 12) + 1 }))
}

/** The days between `today` and `to`, through 31 December of the last year with December days among them. */
export const keptDays = <D extends { readonly date: string }>(days: ReadonlyArray<D>, today: string, to: string): ReadonlyArray<D> => {
  const inWindow = Arr.filter(days, (d) => d.date >= today && d.date <= to)
  const lastDecember = Arr.last(Arr.sort(Arr.filter(Arr.map(inWindow, (d) => d.date), (d) => d.slice(5, 7) === "12"), Order.String))
  const through = Option.map(lastDecember, (d) => `${d.slice(0, 4)}-12-31`)
  return Arr.filter(inWindow, (d) => Option.match(through, { onNone: () => true, onSome: (end) => d.date <= end }))
}
