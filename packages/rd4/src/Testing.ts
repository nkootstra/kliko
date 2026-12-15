/**
 * An in-memory Rd4 for tests: the real SDK runs against it, so tests see what
 * the live API does (one calendar year per request, the 422 refusals for an
 * unknown address and an unpublished year, a validation 422 for a malformed
 * postcode) without the network.
 *
 * The default holds a few addresses at the postcode `0000ZZ`, which no real
 * address has. The live API would refuse that postcode as malformed (real
 * ones start at 1000); the fake accepts any four digits and two letters.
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
import { NO_ADDRESS, NO_YEAR } from "./schemas/Wire.ts"

export interface FakeEntry {
  readonly date: string
  /** Rd4's code: `residual_waste`, `gft`, `best_bag`. */
  readonly type: string
}

/** One address: its published calendar years. A year missing here is "not published". */
export interface FakeAddress {
  readonly years: Readonly<Record<string, ReadonlyArray<FakeEntry>>>
  /** The first year Rd4 knows the address (a home built since): earlier years answer "no such address". */
  readonly knownFrom?: number
}

/** Addresses by `postcode:number:extension`, the extension being the letter and addition together (`A2`). */
export type FakeRd4 = Readonly<Record<string, FakeAddress>>

/** Every `step` days from `start` through `until`. */
export const every = (start: string, step: number, until: string): ReadonlyArray<string> =>
  Arr.makeBy(
    Math.floor(PlainDate.daysBetween(PlainDate.PlainDate.make(start), PlainDate.PlainDate.make(until)) / step) + 1,
    (i) => PlainDate.addDays(PlainDate.PlainDate.make(start), i * step)
  )

const of = (type: string, dates: ReadonlyArray<string>): ReadonlyArray<FakeEntry> => Arr.map(dates, (date) => ({ date, type }))

/**
 * A home's 2026 and 2027, as Rd4 publishes them: residual waste every 4 weeks,
 * PMD every 2 and paper every 4; GFT every 2 weeks but every 4 in December,
 * January and February (Rd4's winter rule, in the dates themselves); the
 * BEST-tas, the Christmas trees, and pruning-waste rounds (by appointment).
 */
export const defaultEntries: ReadonlyArray<FakeEntry> = [
  ...of("residual_waste", every("2026-01-08", 28, "2027-12-31")),
  ...of("pmd", every("2026-01-05", 14, "2027-12-31")),
  ...of("paper", every("2026-01-13", 28, "2027-12-31")),
  ...of("gft", [
    ...every("2026-03-04", 14, "2026-11-25"),
    ...every("2026-12-09", 28, "2027-02-24"),
    ...every("2027-03-10", 14, "2027-11-24")
  ]),
  ...of("best_bag", ["2026-12-22", "2027-03-16", "2027-06-15", "2027-09-14", "2027-12-14"]),
  ...of("christmas_trees", ["2027-01-12"]),
  ...of("pruning_waste", ["2027-03-20", "2027-10-23"])
]

/** The entries of one calendar year. */
export const yearOf = (list: ReadonlyArray<FakeEntry>, year: number): ReadonlyArray<FakeEntry> =>
  Arr.filter(list, (e) => e.date.startsWith(`${year}-`))

/** A calendar published for exactly these years. */
export const published = (list: ReadonlyArray<FakeEntry>, years: ReadonlyArray<number>): FakeAddress => ({
  years: Record.fromEntries(Arr.map(years, (year) => [String(year), yearOf(list, year)]))
})

const home = published(defaultEntries, [2026, 2027])

/** The default: homes in Teststraat, Testdorp (one with a letter, one with a letter and addition) and a flat with shared containers. */
export const defaultRd4: FakeRd4 = {
  "0000ZZ:1:": home,
  "0000ZZ:2:A": home,
  "0000ZZ:4:A2": home,
  "0000ZZ:3:": published([], [2026, 2027])
}

/** A JSON response. */
export const jsonResponse = (request: HttpClientRequest.HttpClientRequest, status: number, body: unknown) =>
  HttpClientResponse.fromWeb(
    request,
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
  )

const refusal = (request: HttpClientRequest.HttpClientRequest, message: string, data: unknown = []) =>
  jsonResponse(request, 422, { success: false, code: 0, message, data })

const param = (url: URL, name: string) => url.searchParams.get(name) ?? ""

/** `/waste-calendar`, as the live API answers it. */
const wasteCalendar = (rd4: FakeRd4, request: HttpClientRequest.HttpClientRequest, url: URL) => {
  const postCode = param(url, "postal_code").replace(/\s+/g, "").toUpperCase()
  if (!/^\d{4}[A-Z]{2}$/.test(postCode)) {
    return refusal(request, "Ongeldige validatie.", {
      errors: { postal_code: ["Postcode is niet geldig (de juiste schrijfwijze is 1234 AB)."] }
    })
  }
  const key = `${postCode}:${param(url, "house_number")}:${param(url, "house_number_extension").toUpperCase()}`
  const known = Option.filter(Record.get(rd4, key), (found) => Number(param(url, "year")) >= (found.knownFrom ?? 0))
  return Option.match(known, {
    onNone: () => refusal(request, `${NO_ADDRESS} voor de ingevulde gegevens.`),
    onSome: (found) =>
      Option.match(Record.get(found.years, param(url, "year")), {
        onNone: () => refusal(request, `${NO_YEAR}.`),
        onSome: (list) =>
          jsonResponse(request, 200, {
            success: true,
            code: 0,
            message: "Jouw kalender.",
            data: {
              items: [Arr.map(list, (e) => ({ date: e.date, month: Number(e.date.slice(5, 7)), type: e.type }))],
              info_text: ""
            }
          })
      })
  })
}

/** Answers like the live API; anything off the calendar endpoint is a plain 404. */
export const respond = (rd4: FakeRd4) => (request: HttpClientRequest.HttpClientRequest, url: URL) =>
  Effect.succeed(
    url.origin === HOST && url.pathname === `${BASE_PATH}/waste-calendar`
      ? wasteCalendar(rd4, request, url)
      : jsonResponse(request, 404, { message: "Not Found" })
  )

/** An `HttpClient` serving the given addresses (the default when none are given). */
export const fakeHttpClient = (rd4: FakeRd4 = defaultRd4): HttpClient.HttpClient =>
  HttpClient.make((request, url) => respond(rd4)(request, url))
