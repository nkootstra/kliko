/**
 * An in-memory MijnAfvalwijzer for tests: the real SDK runs against it, so
 * tests see what the live site does (pages in its markup, the redirect for an
 * unknown address, every date shown twice) without the network.
 *
 * The default holds a few addresses at the postcode `0000ZZ`, which no real
 * address has, in "Teststraat, Testdorp".
 */
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import { PlainDate } from "@kliko/core"
import { HOST } from "./Config.ts"

export interface FakeEntry {
  readonly date: string
  readonly code: string
  readonly label: string
}

export interface FakePage {
  readonly street: string
  /** As the heading shows it; the live site writes towns in capitals. */
  readonly town: string
  /** Every entry; the page groups them by year. */
  readonly entries: ReadonlyArray<FakeEntry>
}

/** Pages by path (`/nl/0000ZZ/1/`, `/nl/0000ZZ/2/A`). Any other path is unknown. */
export type FakeSite = Readonly<Record<string, FakePage>>

const MONTHS = ["januari", "februari", "maart", "april", "mei", "juni", "juli", "augustus", "september", "oktober", "november", "december"]
const WEEKDAYS = ["maandag", "dinsdag", "woensdag", "donderdag", "vrijdag", "zaterdag", "zondag"]

/** `2027-01-07` → `donderdag 7 januari`, as the page writes a date. */
export const dutchDay = (date: string): string => {
  const plain = PlainDate.PlainDate.make(date)
  const { month, day } = PlainDate.toParts(plain)
  return `${WEEKDAYS[PlainDate.isoWeekday(plain) - 1]} ${day} ${MONTHS[month - 1]}`
}

/** Dates from `start` every `step` days through `end`. */
export const every = (start: string, step: number, end: string): ReadonlyArray<string> =>
  Arr.map(
    Arr.range(0, Math.floor(PlainDate.daysBetween(PlainDate.PlainDate.make(start), PlainDate.PlainDate.make(end)) / step)),
    (i) => PlainDate.addDays(PlainDate.PlainDate.make(start), i * step)
  )

const tagged = (code: string, label: string) => (date: string): FakeEntry => ({ date, code, label })

/** A household calendar from mid-December 2026 through 2027, as the live site published it. */
export const defaultEntries: ReadonlyArray<FakeEntry> = [
  ...Arr.map(every("2026-12-15", 14, "2027-12-28"), tagged("restafval", "Restafval")),
  ...Arr.map(every("2026-12-08", 14, "2027-12-28"), tagged("gft", "Groente, Fruit en Tuinafval")),
  ...Arr.map(every("2026-12-10", 28, "2027-12-28"), tagged("papier", "Papier en karton")),
  ...Arr.map(every("2026-12-01", 14, "2027-12-28"), tagged("pmd", "Plastic, Metalen en Drankkartons")),
  tagged("kerstbomen", "Kerstbomen")("2027-01-12")
]

export const defaultSite: FakeSite = {
  "/nl/0000ZZ/1/": { street: "Teststraat", town: "TESTDORP", entries: defaultEntries },
  "/nl/0000ZZ/2/A": { street: "Teststraat", town: "TESTDORP", entries: defaultEntries },
  "/nl/0000ZZ/3/": { street: "Teststraat", town: "TESTDORP", entries: [] }
}

const entryHtml = (e: FakeEntry): string =>
  `<div class="mb-2"><div class="flex"><a href="#waste-${e.code}" class="wasteInfoIcon" style="width: 100%" title="${e.label}">` +
  `<p class="${e.code}"><span class="span-line-break">${dutchDay(e.date)}</span> <br> ` +
  `<span class="afvaldescr line-clamp-2">${e.label}</span></p></a></div></div>`

/** A page in the live site's shape: heading, year lists, the month grid repeating them, then the waste guide. */
export const renderPage = (path: string, page: FakePage): string => {
  const [, , postCode = "", number = ""] = path.split("/")
  const years = Arr.groupBy(page.entries, (e) => e.date.slice(0, 4))
  const sections = Arr.map(Arr.sort(Record.keys(years), (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)), (year) =>
    `<div id="jaar-${year}" class="ophaaldagen" style="margin: initial !important;"><div class="list">${
      Arr.map(years[year] ?? [], entryHtml).join("\n")
    }</div></div>`)
  return [
    "<!DOCTYPE html><html><head>",
    `<title>De Afvalwijzer - ${page.street} ${number} ${postCode} ${page.town}</title>`,
    "</head><body><div class=\"block md:hidden\">",
    ...sections,
    "</div><!-- DESKTOP MONTH NAVIGATION --><div class=\"grid\">",
    ...Arr.map(page.entries, entryHtml),
    "</div><div id=\"waste-restafval\">What goes in the residual waste bin</div>",
    "<p>".concat("Waste guide. ".repeat(200), "</p></body></html>")
  ].join("\n")
}

/** A raw text response with headers. */
export const textResponse = (
  request: HttpClientRequest.HttpClientRequest,
  status: number,
  body: string,
  headers: Readonly<Record<string, string>> = { "content-type": "text/html; charset=UTF-8" }
) => HttpClientResponse.fromWeb(request, new Response(body, { status, headers }))

/** Answers like the live site: a page for a known path, a redirect to `/error` for any other. */
export const respond = (site: FakeSite) => (request: HttpClientRequest.HttpClientRequest, url: URL) =>
  Effect.succeed(
    url.origin !== HOST
      ? textResponse(request, 404, "not found")
      : Option.match(Record.get(site, url.pathname), {
        onNone: () => textResponse(request, 302, "", { location: `${HOST}/error` }),
        onSome: (page) => textResponse(request, 200, renderPage(url.pathname, page))
      })
  )

/** An `HttpClient` serving the given site (the default when none is given). */
export const fakeHttpClient = (site: FakeSite = defaultSite): HttpClient.HttpClient =>
  HttpClient.make((request, url) => respond(site)(request, url))
