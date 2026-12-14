/**
 * An in-memory Irado for tests: the real SDK runs against it, so tests see
 * what the live endpoint does (`{"valid":false}` for an address it does not
 * know, a calendar grouped by year, month and day with `DD/MM/YYYY` dates,
 * `[]` for an address without a bin at the door, the extension matched with
 * case and separators ignored) without the network.
 *
 * The default holds a few addresses at the postcode `0000ZZ`, which no real
 * address has, in Teststraat, Testdorp.
 */
import { PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import { BASE_PATH, HOST } from "./Config.ts"

export interface FakeEntry {
  /** `YYYY-MM-DD`. */
  readonly date: string
  /** Irado's stream name: `rest`, `gft`, `papier`. */
  readonly type: string
}

/** Addresses by `postcode:number:extension`, the extension as Irado's form spells it (`A`, `2`, `A-2`). */
export type FakeIrado = Readonly<Record<string, ReadonlyArray<FakeEntry>>>

/** Every `step` days from `start` through `until`. */
export const every = (start: string, step: number, until: string): ReadonlyArray<string> =>
  Arr.makeBy(
    Math.floor(PlainDate.daysBetween(PlainDate.PlainDate.make(start), PlainDate.PlainDate.make(until)) / step) + 1,
    (i) => PlainDate.addDays(PlainDate.PlainDate.make(start), i * step)
  )

const of = (type: string, dates: ReadonlyArray<string>): ReadonlyArray<FakeEntry> => Arr.map(dates, (date) => ({ date, type }))

/**
 * A home's calendar as Irado published it on 14 December 2026: from that day
 * through the end of 2027, residual waste and GFT every two weeks, paper every
 * four.
 */
export const defaultEntries: ReadonlyArray<FakeEntry> = [
  ...of("rest", every("2026-12-21", 14, "2027-12-31")),
  ...of("gft", every("2026-12-17", 14, "2027-12-31")),
  ...of("papier", every("2026-12-16", 28, "2027-12-31"))
]

/** The default: homes in Teststraat, Testdorp (one with a letter, one with a letter and addition) and a flat with shared containers. */
export const defaultIrado: FakeIrado = {
  "0000ZZ:1:": defaultEntries,
  "0000ZZ:2:A": defaultEntries,
  "0000ZZ:4:A-2": defaultEntries,
  "0000ZZ:3:": []
}

/** A JSON response, with the content type Irado sends. */
export const jsonResponse = (request: HttpClientRequest.HttpClientRequest, status: number, body: unknown) =>
  HttpClientResponse.fromWeb(
    request,
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=UTF-8" } })
  )

/** Irado ignores case and separators in the extension: `A-2`, `A2` and `a 2` are one unit. */
const normalize = (extension: string) => extension.replace(/[\s-]/g, "").toUpperCase()

/** One pickup as Irado writes it. */
const rawPickup = (entry: FakeEntry) => {
  const [year = "", month = "", day = ""] = entry.date.split("-")
  return {
    date: `${day}/${month}/${year}`,
    time: 0,
    day: Number(day),
    month: Number(month),
    year: Number(year),
    localAreaCode: "TD-TEST01",
    type: entry.type
  }
}

/** Pickups by year, month and day (unpadded keys), as Irado groups them; `[]` for none, as PHP writes an empty array. */
export const grid = (list: ReadonlyArray<FakeEntry>): unknown => {
  if (!Arr.isReadonlyArrayNonEmpty(list)) return []
  const byYear = Arr.groupBy(list, (e) => String(Number(e.date.slice(0, 4))))
  return Record.map(byYear, (inYear) =>
    Record.map(Arr.groupBy(inYear, (e) => String(Number(e.date.slice(5, 7)))), (inMonth) =>
      Record.map(Arr.groupBy(inMonth, (e) => String(Number(e.date.slice(8, 10)))), (inDay) => Arr.map(inDay, rawPickup))))
}

/** The calendar answer for a known address, with the fields Kliko ignores filled in too. */
export const calendarBody = (list: ReadonlyArray<FakeEntry>) => {
  const types = Arr.dedupe(Arr.map(list, (e) => e.type))
  return {
    valid: true,
    data: [],
    calendar_data: {
      ServiceAddressFull: "Teststraat 1, 0000ZZ Testdorp",
      localArea: { "TD-TEST01": "Testdorp" },
      types: Arr.isReadonlyArrayNonEmpty(types) ? Record.fromEntries(Arr.map(types, (t) => [t, t])) : [false],
      type_pickups: [],
      nextPickups: [],
      pickups: grid(list)
    }
  }
}

const param = (url: URL, name: string) => url.searchParams.get(name) ?? ""

const lookup = (irado: FakeIrado, url: URL) => {
  const postCode = param(url, "zipcode").replace(/\s+/g, "").toUpperCase()
  const wanted = `${postCode}:${param(url, "number")}:${normalize(param(url, "extention"))}`
  return Arr.findFirst(Record.toEntries(irado), ([key]) => {
    const [code = "", number = "", extension = ""] = key.split(":")
    return `${code}:${number}:${normalize(extension)}` === wanted
  })
}

/** Answers like the live endpoint; anything else under the namespace is WordPress's JSON 404. */
export const respond = (irado: FakeIrado) => (request: HttpClientRequest.HttpClientRequest, url: URL) =>
  Effect.succeed(
    url.origin === HOST && url.pathname === `${BASE_PATH}/location/address/calendar/pickups`
      ? Option.match(lookup(irado, url), {
        onNone: () => jsonResponse(request, 200, { valid: false }),
        onSome: ([, list]) => jsonResponse(request, 200, calendarBody(list))
      })
      : jsonResponse(request, 404, { code: "rest_no_route", message: "No route was found matching the URL and request method.", data: { status: 404 } })
  )

/** An `HttpClient` serving the given addresses (the default when none are given). */
export const fakeHttpClient = (irado: FakeIrado = defaultIrado): HttpClient.HttpClient =>
  HttpClient.make((request, url) => respond(irado)(request, url))
