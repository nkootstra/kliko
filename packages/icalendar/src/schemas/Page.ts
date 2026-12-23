/**
 * The address's own URLs on a Sitebox calendar site, and what its result
 * page says.
 *
 * The result page for a known address (December 2026, Borsele) is a 200
 * whose "Downloads" lists, per published year, a PDF and a calendar file:
 *
 *   <a href="/afval/afvalkalender/2027/0000ZZ-1.ics" class="file-ical">Persoonlijke afvalkalender 2027</a>
 *
 * A year the municipality has not published for the address has no link.
 * The page is read for exactly these links, the ones `icsPath` gives for
 * this address: links for another address, or another kind of file, don't
 * count. A 200 without any is not a page Kliko knows (an error, never "no
 * pickups"). An unknown address never gets a 200 (see `operations/request.ts`).
 */
import { PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Schema from "effect/Schema"
import type { Sitebox } from "../Registry.ts"

/** What made a result page unreadable: a fixed reason, never page content. */
export class PageProblem extends Schema.TaggedError<PageProblem>()("PageProblem", {
  issue: Schema.String
}) {}

/** An address as the site knows it: postcode, number, letter and addition. */
export interface Key {
  readonly postCode: string
  readonly houseNumber: string
  /** `""` when the address has none; uppercase. */
  readonly houseLetter: string
  /** `""` when the address has none; uppercase. Only for a source that takes additions (`hyphenBetweenDigits`). */
  readonly addition: string
}

const DIGIT = /^\d$/

/**
 * The `{house}` part of the paths, as the site's own form sends residents: number, letter and addition joined,
 * with a hyphen only between two digits: `12A`, `12-3`, `12A3` (never `12A-3`), and `12B101` for an addition
 * that starts with a letter (never `12-B101`). Two units can share a spelling (`12` with addition `A3`, and `12A`
 * with addition `3`); the address lookup refuses such a unit.
 */
export const house = (key: Key): string => {
  const base = `${key.houseNumber}${key.houseLetter}`
  if (key.addition === "") return base
  return DIGIT.test(base.slice(-1)) && DIGIT.test(key.addition.slice(0, 1)) ? `${base}-${key.addition}` : `${base}${key.addition}`
}

/** The most text the SDK reads of a result page; Borsele's is about 64 kB. */
export const MAX_PAGE_BYTES = 512 * 1024

const fill = (template: string, key: Key, year: string): string =>
  template
    .replace("{postcode}", key.postCode)
    .replace("{house}", house(key))
    .replace("{year}", year)

/** The result page's path for an address. */
export const pagePath = (source: Sitebox, key: Key): string => fill(source.pagePath, key, "")

/** The calendar file's path for an address and year. */
export const icsPath = (source: Sitebox, key: Key, year: number): string => fill(source.icsPath, key, String(year))

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/**
 * The years the page links a calendar file for this address, in order. Fails
 * (with a fixed reason, never page content) when it links none.
 */
export const publishedYears = (source: Sitebox, key: Key, html: string): Effect.Effect<ReadonlyArray<number>, PageProblem> => {
  const [before = "", after = ""] = escape(fill(source.icsPath, key, "\u0000")).split("\u0000")
  const link = new RegExp(`href="(?:${escape(source.host)})?${before}(\\d{4})${after}"`, "g")
  const years = Arr.dedupe(Arr.sort(Array.from(html.matchAll(link), (match) => Number(match[1])), Order.Number))
  return Arr.isReadonlyArrayNonEmpty(years)
    ? Effect.succeed(years)
    : Effect.fail(new PageProblem({ issue: "the result page links no calendar file for the address" }))
}

/** A day as the page writes it, without its year: `Vrijdag 1 januari`. */
interface PageDay {
  readonly weekday: number
  readonly day: number
  readonly month: number
}

/** A collection the page says moved: its stream, the day struck out and the day it takes place instead. */
export interface Moved {
  readonly stream: string
  readonly from: PageDay
  readonly to: PageDay
}

const WEEKDAYS = ["maandag", "dinsdag", "woensdag", "donderdag", "vrijdag", "zaterdag", "zondag"]
const MONTHS = ["januari", "februari", "maart", "april", "mei", "juni", "juli", "augustus", "september", "oktober", "november", "december"]

const pageDay = (text: string): Option.Option<PageDay> => {
  const [, weekday = "", day = "", month = ""] = /^\s*([a-z]+)\s+(\d{1,2})\s+([a-z]+)/.exec(text.toLowerCase()) ?? []
  const read = { weekday: WEEKDAYS.indexOf(weekday) + 1, day: Number(day), month: MONTHS.indexOf(month) + 1 }
  return read.weekday > 0 && read.month > 0 ? Option.some(read) : Option.none()
}

/** The text between the first `open` and the next `close`, or none. By position, so any page takes one pass. */
const between = (text: string, open: string, close: string): Option.Option<string> => {
  const start = text.indexOf(open)
  const end = start < 0 ? -1 : text.indexOf(close, start + open.length)
  return end < 0 ? Option.none() : Option.some(text.slice(start + open.length, end))
}

/**
 * The collections the page's list says moved (Goes, December 2026), each under its stream's title:
 *
 *   <h3 class="garbage-dates-title">Grijze container</h3>...<ul class="garbage-dates-list">
 *   <li><del>Vrijdag  1 januari<span class="sr-only">Datum vervalt, nieuwe datum</span></del> <ins>Woensdag 30 december</ins></li>
 *
 * A line that does not read exactly so is left out: it confirms nothing.
 */
export const movedCollections = (html: string): ReadonlyArray<Moved> =>
  Arr.flatMap(Arr.drop(html.split("<h3"), 1), (section) =>
    Arr.flatMap(Option.toArray(Option.all([between(section, ">", "</h3>"), between(section, '<ul class="garbage-dates-list">', "</ul>")])), ([title, list]) =>
      Arr.getSomes(Arr.map(Arr.drop(list.split("<li"), 1), (rest) => {
        const [line = ""] = rest.split("</li>")
        return Option.map(
          Option.all([Option.flatMap(between(line, "<del>", "</del>"), pageDay), Option.flatMap(between(line, "<ins>", "</ins>"), pageDay)]),
          ([from, to]): Moved => ({ stream: title.trim(), from, to })
        )
      }))))

const isDay = (date: PlainDate.PlainDate, on: PageDay): boolean => {
  const { day, month } = PlainDate.toParts(date)
  return day === on.day && month === on.month && PlainDate.isoWeekday(date) === on.weekday
}

/** The collections of `year` the page says moved: the stream (lower case), its old day and its new one, at most a week apart. */
export const movedFrom = (moved: ReadonlyArray<Moved>, year: number): ReadonlyArray<{ readonly stream: string; readonly old: PlainDate.PlainDate; readonly date: PlainDate.PlainDate }> =>
  Arr.flatMap(moved, ({ from, stream, to }) =>
    Arr.flatMap(Option.toArray(PlainDate.fromParts({ year, month: from.month, day: from.day })), (old) =>
      isDay(old, from)
        ? Arr.map(
          Arr.filter(Arr.map(Arr.range(-7, 7), (days) => PlainDate.addDays(old, days)), (date) => isDay(date, to)),
          (date) => ({ stream: stream.toLowerCase(), old, date })
        )
        : []))
