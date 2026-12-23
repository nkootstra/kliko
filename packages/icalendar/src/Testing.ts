/**
 * In-memory Borsele and Goes calendar sites (Sitebox) and an address register, for tests.
 *
 * The site answers like the live one (December 2026): the result page for a
 * known address is a 200 linking a PDF and a calendar file per published
 * year; for an address it does not know, a 302 back to the page with
 * `command=Default`. A calendar file is a 200 for any address and year, empty
 * when the site has nothing for it. Goes's differs where the live one does:
 * pages at `/{postcode}-{house}.html` and files at `/{year}/{postcode}-{house}.ics`,
 * an addition after a hyphen (`4-2`) or right after a letter (`4A2`), an unknown address redirected to
 * `/?errorGarbageAddress=true`, and a file it has nothing for redirected to
 * its home page. The register lists the addresses under
 * each postcode, as PDOK does. Every address is on the fake postcode `0000ZZ`
 * (real postcodes start at 1000), in Teststraat, Testdorp.
 */
import { AddressRegister, PlainDate, Testing as CoreTesting } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import type * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Record from "effect/Record"

/** Borsele's calendar site. */
export const HOST = "https://afvalkalender.borsele.nl"

/** Goes's calendar site. */
export const GOES_HOST = "https://afvalkalender.goes.nl"

/** One collection: a `YYYY-MM-DD` day and the name the file gives it. */
export interface FakeEntry {
  readonly date: string
  readonly summary: string
}

export interface FakeSite {
  /** What the site knows, by `postcode/house` (`0000ZZ/2A`), then by year: that year's collections. */
  readonly homes: Readonly<Record<string, Readonly<Record<string, ReadonlyArray<FakeEntry>>>>>
  /** What Goes's site knows, the same way (`0000ZZ/4A2`). */
  readonly goes: Readonly<Record<string, Readonly<Record<string, ReadonlyArray<FakeEntry>>>>>
  /** Goes homes (`0000ZZ/1`) whose page lists no next collections, as Goes's does for a home without kerbside collection. */
  readonly noDatesList?: ReadonlyArray<string>
  /** Goes homes (`0000ZZ/1`) whose page says collections moved: the stream, the struck-out day and the new one, as the page writes them. */
  readonly moved?: Readonly<Record<string, ReadonlyArray<readonly [stream: string, from: string, to: string]>>>
  /** What the register lists, by postcode. */
  readonly register: Readonly<Record<string, ReadonlyArray<AddressRegister.RegisteredAddress>>>
}

/** Every `step` days from `start` through `until`. */
export const every = (start: string, step: number, until: string): ReadonlyArray<string> =>
  Arr.makeBy(
    Math.floor(PlainDate.daysBetween(PlainDate.PlainDate.make(start), PlainDate.PlainDate.make(until)) / step) + 1,
    (i) => PlainDate.addDays(PlainDate.PlainDate.make(start), i * step)
  )

const of = (summary: string, dates: ReadonlyArray<string>): ReadonlyArray<FakeEntry> => Arr.map(dates, (date) => ({ date, summary }))

/** A Borsele-style home's year: GFT and residual waste on alternate Mondays, paper every four weeks on a Tuesday. */
export const yearOf = (year: number): ReadonlyArray<FakeEntry> => {
  const firstMonday = PlainDate.addDays(PlainDate.PlainDate.make(`${year}-01-01`), (8 - PlainDate.isoWeekday(PlainDate.PlainDate.make(`${year}-01-01`))) % 7)
  const end = `${year}-12-31`
  return [
    ...of("Groene container", every(PlainDate.addDays(firstMonday, 7), 14, end)),
    ...of("Grijze container", every(firstMonday, 14, end)),
    ...of("Papierinzameling", every(PlainDate.addDays(firstMonday, 1), 28, end))
  ]
}

/** 2026 and 2027, as Borsele had published them in December 2026. */
export const published = (...years: ReadonlyArray<number>): Readonly<Record<string, ReadonlyArray<FakeEntry>>> =>
  Record.fromEntries(Arr.map(years, (year) => [String(year), yearOf(year)] as const))

/** A Goes-style home's year: a Borsele-style year, with the Christmas tree on the second GFT day. */
export const goesYearOf = (year: number): ReadonlyArray<FakeEntry> => {
  const days = yearOf(year)
  const tree = Arr.filter(days, (e) => e.summary === "Groene container")[1]
  return tree === undefined ? days : [...days, { date: tree.date, summary: "Kerstboom" }]
}

/**
 * The default: at Borsele, Teststraat 1 and 2A have 2026 and 2027; 3 is a
 * new home with only 2027. Teststraat 2 and 4 are in the register but
 * Borsele's site does not know them; 4A-2 has an addition. At Goes,
 * Teststraat 1 and 4A-2 (its page `4A2`) have 2026 and 2027 (with the Christmas tree); Goes
 * does not know the others.
 */
export const defaultSite: FakeSite = {
  homes: {
    "0000ZZ/1": published(2026, 2027),
    "0000ZZ/2A": published(2026, 2027),
    "0000ZZ/3": published(2027)
  },
  goes: {
    "0000ZZ/1": { "2026": goesYearOf(2026), "2027": goesYearOf(2027) },
    "0000ZZ/4A2": { "2026": goesYearOf(2026), "2027": goesYearOf(2027) }
  },
  register: { "0000ZZ": CoreTesting.testAddresses }
}

/** `20270111`, as the file writes a day. */
const compact = (date: string) => date.replace(/-/g, "")

/** A calendar file as Borsele's site writes one: CRLF lines, a date-only `DTSTART`, the year as `DESCRIPTION`. */
export const render = (year: string, list: ReadonlyArray<FakeEntry>): string =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//CARE Internet Services//Sitebox CMS",
    "METHOD:PUBLISH",
    ...Arr.flatMap(list, (entry, i) => [
      "BEGIN:VEVENT",
      `UID:${year}-${i}@afvalkalender.test`,
      "DTSTAMP:20261214T080000Z",
      `DTSTART;VALUE=DATE:${compact(entry.date)}`,
      `SUMMARY:${entry.summary}`,
      `DESCRIPTION:${year}`,
      "TRANSP:TRANSPARENT",
      "END:VEVENT"
    ]),
    "END:VCALENDAR",
    ""
  ].join("\r\n")

/** The result page's downloads for an address, as Goes's lists them. */
export const goesPage = (postCode: string, house: string, years: ReadonlyArray<string>, datesList = true, moved: ReadonlyArray<readonly [string, string, string]> = []): string =>
  [
    "<html><body><main><h2>Eerstvolgende inzameldata</h2>",
    ...(datesList ? ['<ul class="garbage-dates-list"><li class="garbage-dates-title">Groene container</li></ul>'] : []),
    ...Arr.map(moved, ([stream, from, to]) =>
      `<div class="icon-restafval"><h3 class="garbage-dates-title">${stream}</h3><p>Restafval</p></div><ul class="garbage-dates-list">` +
      `<li><del>${from}<span class="sr-only">Datum vervalt, nieuwe datum</span></del> <ins>${to}</ins></li><li>Vrijdag 8 januari</li></ul>`),
    "<h2>Downloads</h2>",
    ...Arr.map(years, (year) =>
      `<h3>Afvalkalender ${year}</h3>` +
      `<p><a href="/${year}/${postCode}-${house}.pdf" class="file-pdf">Persoonlijke afvalkalender ${year}</a></p>` +
      `<p><a href="/${year}/${postCode}-${house}.ics" class="file-ical">Persoonlijke afvalkalender ${year}</a></p>`),
    "</main></body></html>"
  ].join("\n")

/** The result page's downloads for an address, as Borsele's lists them. */
export const page = (postCode: string, house: string, years: ReadonlyArray<string>): string =>
  [
    "<html><body><main><h2>Eerstvolgende inzameldata</h2><h2>Downloads</h2>",
    ...Arr.map(years, (year) =>
      `<h3>Afvalkalender ${year}</h3>` +
      `<p><a href="/afval/afvalkalender/${year}/${postCode}-${house}.pdf" class="file-pdf">Persoonlijke afvalkalender ${year}</a></p>` +
      `<p><a href="/afval/afvalkalender/${year}/${postCode}-${house}.ics" class="file-ical">Persoonlijke afvalkalender ${year}</a></p>`),
    "</main></body></html>"
  ].join("\n")

const response = (request: HttpClientRequest.HttpClientRequest, status: number, body: string | null, headers: Record<string, string> = {}) =>
  HttpClientResponse.fromWeb(request, new Response(body, { status, headers }))

const PAGE = /^\/afval\/afvalkalender\/(\d{4}[A-Z]{2})\/(\d+[A-Z]?)$/
const ICS = /^\/afval\/afvalkalender\/(\d{4})\/(\d{4}[A-Z]{2})-(\d+[A-Z]?)\.ics$/

const GOES_PAGE = /^\/(\d{4}[A-Z]{2})-(\d+[A-Z]?(?:-?[A-Z0-9]+)?)\.html$/
const GOES_ICS = /^\/(\d{4})\/(\d{4}[A-Z]{2})-(\d+[A-Z]?(?:-?[A-Z0-9]+)?)\.ics$/

const html = { "content-type": "text/html; charset=UTF-8" }

/** Answers like Goes's live site. */
const respondGoes = (fake: FakeSite, request: HttpClientRequest.HttpClientRequest, url: URL) => {
  const asPage = GOES_PAGE.exec(url.pathname)
  if (asPage !== null) {
    const [, postCode = "", house = ""] = asPage
    return Option.match(Record.get(fake.goes, `${postCode}/${house}`), {
      onNone: () => response(request, 302, "Found", { location: "/?errorGarbageAddress=true", ...html }),
      onSome: (years) =>
        response(request, 200, goesPage(postCode, house, Record.keys(years), !Arr.contains(fake.noDatesList ?? [], `${postCode}/${house}`), fake.moved?.[`${postCode}/${house}`]), html)
    })
  }
  const asIcs = GOES_ICS.exec(url.pathname)
  if (asIcs !== null) {
    const [, year = "", postCode = "", house = ""] = asIcs
    return Option.match(Option.flatMap(Record.get(fake.goes, `${postCode}/${house}`), (years) => Record.get(years, year)), {
      onNone: () => response(request, 302, "Found", { location: `${GOES_HOST}/`, ...html }),
      onSome: (list) => response(request, 200, render(year, list), { "content-type": "text/calendar;charset=UTF-8" })
    })
  }
  return response(request, 404, "Not Found")
}

/** Answers like the live sites; anything else is a plain 404. */
export const respond = (fake: FakeSite) => (request: HttpClientRequest.HttpClientRequest, url: URL) =>
  Effect.sync(() => {
    if (url.origin === GOES_HOST) return respondGoes(fake, request, url)
    if (url.origin !== HOST) return response(request, 404, "Not Found")
    const asPage = PAGE.exec(url.pathname)
    if (asPage !== null) {
      const [, postCode = "", house = ""] = asPage
      return Option.match(Record.get(fake.homes, `${postCode}/${house}`), {
        onNone: () =>
          response(request, 302, "Found", { location: `${url.pathname}?module=GemeenteGarbage&command=Default`, "content-type": "text/html" }),
        onSome: (years) => response(request, 200, page(postCode, house, Record.keys(years)), { "content-type": "text/html; charset=UTF-8" })
      })
    }
    const asIcs = ICS.exec(url.pathname)
    if (asIcs !== null) {
      const [, year = "", postCode = "", house = ""] = asIcs
      const list = Option.getOrElse(
        Option.flatMap(Record.get(fake.homes, `${postCode}/${house}`), (years) => Record.get(years, year)),
        () => []
      )
      return response(request, 200, render(year, list), { "content-type": "text/calendar;charset=UTF-8" })
    }
    return response(request, 404, "Not Found")
  })

/** An `HttpClient` serving the given site (the default when none is given). */
export const fakeHttpClient = (fake: FakeSite = defaultSite): HttpClient.HttpClient =>
  HttpClient.make((request, url) => respond(fake)(request, url))

/** The in-memory register for the given site. */
export const fakeRegister = (fake: FakeSite = defaultSite): Layer.Layer<AddressRegister.AddressRegister> =>
  CoreTesting.layerRegister(fake.register)
