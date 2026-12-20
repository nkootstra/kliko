/**
 * What the SDK reads from the two pages of Omrin's calendar form: the form's
 * hidden tokens, and the result page after it was sent.
 *
 * Both are untrusted HTML: nothing in them is executed or followed, and the
 * reader fails closed. A page that is not in the form the SDK knows is an
 * error, never fewer days.
 *
 * The result page (`/zelf-regelen/afvalkalender?step=1`), as observed in
 * December 2026:
 *
 * - One tab per year (`<label for="tab0">2026</label>`), each with one block
 *   per stream: the stream's name (`data-toggle-title`), Omrin's note on it
 *   (`role='tooltip'`: how to put it out, or where to bring it; the wording
 *   can differ between homes in one municipality), and its days as twice six months
 *   (`table--calendar-mobile`: a month per column, `Jan` … `Dec`, a day per
 *   cell). The same days are repeated in one twelve-month table for wide
 *   screens (`table--calendar-desktop`), which the SDK does not read.
 * - A day marked `*` ("Let op gewijzigde inzameldag") moved from its usual
 *   weekday: it is still a pickup day.
 * - A stream without any day is listed too (a container in the
 *   neighbourhood, say): it has no pickups at the door.
 * - The page never names the address in text. Its download links for the
 *   year's PDF do: `/api/CalendarPdf?zipCode=0000%20ZZ&houseNumber=1&addition=…&year=2027`,
 *   exactly as the form was sent. The SDK reads them to confirm the session
 *   holds the address it sent, and nothing else from them.
 * - With no address in the session, or an address Omrin does not know, the
 *   page lists no year: its tab list is empty (`<div class="tabs"></div>`)
 *   and the section holds no text. Omrin's lookup knows some addresses its
 *   calendar does not (seen in Eemsdelta and Heerenveen, December 2026): for
 *   those the form gives this same page, tag for tag.
 */
import { PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Option from "effect/Option"
import * as Result from "effect/Result"

/** The form's hidden fields that must be sent back with it. */
export interface Tokens {
  readonly verification: string
  readonly ufprt: string
}

const hidden = (html: string, name: string): Option.Option<string> =>
  Option.flatMap(
    Option.fromNullishOr(new RegExp(`<input name="${name}" type="hidden" value="([A-Za-z0-9_\\-=+/]{16,2048})"`).exec(html)),
    ([, value]) => Option.fromNullishOr(value)
  )

/** The form's tokens, if the page holds the calendar form. */
export const readTokens = (html: string): Option.Option<Tokens> =>
  Option.all({ verification: hidden(html, "__RequestVerificationToken"), ufprt: hidden(html, "ufprt") })

/** The address the page's download links name: postcode as written (`0000 ZZ`), number, suffix as sent. */
export interface Echo {
  readonly zipCode: string
  readonly houseNumber: string
  readonly addition: string
}

/** One stream of one year: Omrin's name for it, its note (the tooltip's text, empty if none) and its days. */
export interface Stream {
  readonly name: string
  readonly note: string
  readonly days: ReadonlyArray<PlainDate.PlainDate>
}

/** One year's tab. */
export interface Year {
  readonly year: number
  readonly streams: ReadonlyArray<Stream>
}

/** What a result page says. */
export interface Calendar {
  /** The address the download links name; none if the page has none. */
  readonly echo: Option.Option<Echo>
  readonly years: ReadonlyArray<Year>
  /**
   * The page Omrin gives an address its calendar does not know: the calendar
   * section's tab list is empty (`<div class="tabs"></div>`, nothing in it, not
   * even a year without days) and the section holds no text. Never true for a
   * page that lists a year, with days or without.
   */
  readonly unknown: boolean
}

const MONTHS: ReadonlyArray<string> = ["Jan", "Feb", "Mrt", "Apr", "Mei", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dec"]

/** A numeric character reference's character; a space for one that names no character. */
const codePoint = (code: number): string => (code > 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : " ")

const decode = (text: string): string =>
  text
    .replace(/&#x([0-9A-Fa-f]{1,6});/g, (_, hex: string) => codePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d{1,7});/g, (_, decimal: string) => codePoint(Number(decimal)))
    .replace(/&amp;/g, "&")
    .replace(/&#x27;|&#39;|&#039;/g, "'")
    .replace(/&quot;/g, "\"")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim()

const LINK = /href="\/api\/CalendarPdf\?([^"]*)"/g

/** A percent-encoded value, or none when its escapes are malformed (`decodeURIComponent` would throw). */
const uriDecoded = Option.liftThrowable(decodeURIComponent)

/** The address one download link names, or none if it is not in the known form. */
const echoOf = (query: string): Option.Option<Echo> => {
  const match = /^zipCode=([^&]*)&amp;houseNumber=(\d{1,5})(?:&amp;addition=([^&]*))?&amp;year=\d{4}$/.exec(query)
  if (match === null) return Option.none()
  const [, zipCode, houseNumber, addition] = match
  if (zipCode === undefined || houseNumber === undefined) return Option.none()
  return Option.all({ zipCode: uriDecoded(zipCode), addition: addition === undefined ? Option.some("") : uriDecoded(addition) }).pipe(
    Option.map(({ addition, zipCode }) => ({ zipCode, houseNumber, addition }))
  )
}

const sameEcho = (a: Echo, b: Echo): boolean =>
  a.zipCode === b.zipCode && a.houseNumber === b.houseNumber && a.addition === b.addition

/**
 * The one address every download link names, or none when the page has no
 * link. A link not in the known form, or links that disagree, fail with which
 * of the two it was (fixed text, never a value from the page).
 */
const readEcho = (html: string): Result.Result<Option.Option<Echo>, string> => {
  const links = Arr.map(Arr.fromIterable(html.matchAll(LINK)), ([, query]) => echoOf(query ?? ""))
  if (!Arr.isReadonlyArrayNonEmpty(links)) return Result.succeed(Option.none())
  const read = Arr.getSomes(links)
  if (read.length !== links.length) return Result.fail("a download link not in the expected form")
  const [first] = read
  return first !== undefined && Arr.every(read, (e) => sameEcho(e, first))
    ? Result.succeed(Option.some(first))
    : Result.fail("the download links name different addresses")
}

/** A cell: empty, or a day of the month, perhaps marked as moved. */
const CELL = /^(?:(\d{1,2})(?:<span class="text--small">\*<\/span>)?)?$/

/** The days of one mobile table: its six month headers, then rows of cells under them. */
const readTable = (table: string, year: number): Option.Option<ReadonlyArray<PlainDate.PlainDate>> => {
  const heads = Arr.map(Arr.fromIterable(table.matchAll(/<th scope="col">\s*([^<]*?)\s*<\/th>/g)), ([, m]) => m ?? "")
  const months = Arr.map(heads, (head) => MONTHS.indexOf(head))
  if (heads.length !== 6 || Arr.some(months, (m) => m < 0)) return Option.none()
  const body = /<tbody>([\s\S]*?)<\/tbody>/.exec(table)?.[1]
  if (body === undefined) return Option.none()
  const rows = Arr.map(Arr.fromIterable(body.matchAll(/<tr>([\s\S]*?)<\/tr>/g)), ([, row]) => row ?? "")
  // Nothing but rows in the body.
  if (body.replace(/<tr>[\s\S]*?<\/tr>/g, "").trim() !== "") return Option.none()
  const cells = Arr.map(rows, (row) => ({
    cells: Arr.map(Arr.fromIterable(row.matchAll(/<td>([\s\S]*?)<\/td>/g)), ([, cell]) => (cell ?? "").trim()),
    rest: row.replace(/<td>[\s\S]*?<\/td>/g, "").trim()
  }))
  if (Arr.some(cells, (row) => row.rest !== "" || row.cells.length > 6)) return Option.none()
  const days = Arr.flatMap(cells, (row) =>
    Arr.map(row.cells, (cell, column) => {
      const match = CELL.exec(cell)
      if (match === null) return Option.none<Option.Option<PlainDate.PlainDate>>()
      const [, day] = match
      if (day === undefined) return Option.some(Option.none<PlainDate.PlainDate>())
      const month = months[column]
      if (month === undefined) return Option.none()
      return Option.map(PlainDate.fromParts({ year, month: month + 1, day: Number(day) }), Option.some)
    }))
  return Option.map(Option.all(days), Arr.getSomes)
}

/** A stream's note: the tooltip's text, tags dropped and entities read; empty when there is none. */
const readNote = (block: string): string => {
  const tooltip = /role='tooltip'>([\s\S]*?)<div data-popper-arrow/.exec(block)?.[1]
  return tooltip === undefined ? "" : decode(tooltip.replace(/<[^>]*>/g, " "))
}

/** One stream block of a tab. */
const readStream = (block: string, year: number): Option.Option<Stream> => {
  const name = /data-toggle-title>\s*([^<]+?)\s*</.exec(block)?.[1]
  if (name === undefined || decode(name) === "") return Option.none()
  const tables = Arr.map(
    Arr.fromIterable(block.matchAll(/<table class="table table--calendar-mobile">([\s\S]*?)<\/table>/g)),
    ([, table]) => table ?? ""
  )
  if (tables.length !== 2) return Option.none()
  return Option.map(Option.all(Arr.map(tables, (table) => readTable(table, year))), (parts) => ({
    name: decode(name),
    note: readNote(block),
    days: Arr.dedupe(Arr.sort(Arr.flatten(parts), PlainDate.Order))
  }))
}

/** One year's tab: its label, then its stream blocks. */
const readYear = (tab: string): Option.Option<Year> => {
  const label = /^[^>]*>\s*<label for="tab\d{1,2}">(\d{4})<\/label>/.exec(tab)?.[1]
  if (label === undefined) return Option.none()
  const year = Number(label)
  const blocks = Arr.drop(tab.split(/<div class="toggle__item" data-toggle-item>/), 1)
  return Option.map(Option.all(Arr.map(blocks, (block) => readStream(block, year))), (streams) => ({ year, streams }))
}

/**
 * The result page: the address its links name, and every year's streams.
 * Fails with where the page broke the form above, never with a value from it.
 */
export const readResult = (html: string): Result.Result<Calendar, string> => {
  const tabs = /<div class="tabs">([\s\S]*?)<h3>Downloads<\/h3>/.exec(html)?.[1]
  if (tabs === undefined) return Result.fail("the page has no calendar section")
  const echo = readEcho(html)
  if (Result.isFailure(echo)) return Result.fail(echo.failure)
  const parts = Arr.drop(tabs.split(/<input type="radio" name="tabs"/), 1)
  if (parts.length === 0) {
    // No year at all: only Omrin's exact "unknown address" form is read, anything else is a changed page.
    return /^\s*<\/div>/.test(tabs) && tabs.replace(/<[^>]*>/g, "").trim() === ""
      ? Result.succeed({ echo: echo.success, years: [], unknown: true })
      : Result.fail("a calendar section with no year, not in the expected form")
  }
  const years = Option.all(Arr.map(parts, readYear))
  if (Option.isNone(years)) return Result.fail("a year tab not in the expected form")
  const labels = Arr.map(years.value, (y) => y.year)
  if (Arr.dedupe(labels).length !== labels.length) return Result.fail("a year listed twice")
  return Result.succeed({ echo: echo.success, years: years.value, unknown: false })
}
