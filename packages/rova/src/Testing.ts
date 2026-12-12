/**
 * An in-memory ROVA for tests: the real SDK runs against it, so tests see
 * what the live API does (the 404 for an unknown address, an empty calendar
 * for one, the current year's answer that also holds next year) without the
 * network.
 *
 * The default holds a few addresses at the postcode `0000ZZ`, which no real
 * address has, in "Teststraat, Testdorp".
 */
import { PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import { HOST } from "./Config.ts"

export interface FakeEntry {
  readonly date: string
  readonly code: string
  readonly title: string
}

export interface FakeAddress {
  readonly street: string
  /** In capitals, as ROVA writes it. */
  readonly city: string
  /** ROVA's number for the municipality (see `Registry.ts`). */
  readonly rovaId: number
  readonly entries: ReadonlyArray<FakeEntry>
  /** The GRIP-wagen's listed days near the address; absent where the municipality has none (204). */
  readonly grip?: ReadonlyArray<string>
}

/** Addresses by `postcode:number:addition`, ROVA's addition being the letter and addition together (`A2`). */
export type FakeRova = Readonly<Record<string, FakeAddress>>

/** Every `step` days from `start` through `until`. */
export const every = (start: string, step: number, until: string): ReadonlyArray<string> =>
  Arr.makeBy(
    Math.floor(PlainDate.daysBetween(PlainDate.PlainDate.make(start), PlainDate.PlainDate.make(until)) / step) + 1,
    (i) => PlainDate.addDays(PlainDate.PlainDate.make(start), i * step)
  )

const entries = (code: string, title: string, dates: ReadonlyArray<string>): ReadonlyArray<FakeEntry> =>
  Arr.map(dates, (date) => ({ date, code, title }))

/**
 * A calendar from December 2026 through 2027, as ROVA publishes them: residual
 * waste every 4 weeks, garden waste every 2, PMD every 2 and paper every 4.
 */
export const defaultEntries: ReadonlyArray<FakeEntry> = [
  ...entries("RST", "Restafval", every("2026-12-17", 28, "2027-12-31")),
  ...entries("GFT", "Gft", every("2026-12-14", 14, "2027-12-31")),
  ...entries("PMD", "Pmd", every("2026-12-15", 14, "2027-12-31")),
  ...entries("PAP", "Oud papier en karton", every("2026-12-22", 28, "2027-12-31"))
]

/** The GRIP-wagen's days near the default homes: the drop-off truck, not a bin. */
export const defaultGrip: ReadonlyArray<string> = ["2027-01-09"]

/** The default: two homes and a flat with shared containers in Zwolle, and a home in Kampen (not served through ROVA). */
export const defaultRova: FakeRova = {
  "0000ZZ:1:": { street: "Teststraat", city: "TESTDORP", rovaId: 21, entries: defaultEntries, grip: defaultGrip },
  "0000ZZ:2:A": { street: "Teststraat", city: "TESTDORP", rovaId: 21, entries: defaultEntries, grip: defaultGrip },
  "0000ZZ:3:": { street: "Teststraat", city: "TESTDORP", rovaId: 21, entries: [] },
  "0000ZZ:4:": { street: "Teststraat", city: "TESTDORP", rovaId: 8, entries: defaultEntries }
}

/** A JSON response. */
export const jsonResponse = (request: HttpClientRequest.HttpClientRequest, status: number, body: unknown) =>
  HttpClientResponse.fromWeb(
    request,
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8" } })
  )

const param = (url: URL, name: string) => url.searchParams.get(name) ?? ""

/** `/api/address`, as the live API answers it. */
const address = (rova: FakeRova, request: HttpClientRequest.HttpClientRequest, url: URL) => {
  const [postCode, houseNumber, addition] = [param(url, "postalCode"), param(url, "housenumber"), param(url, "addition")]
  return Option.match(Record.get(rova, `${postCode}:${houseNumber}:${addition.toUpperCase()}`), {
    onNone: () => jsonResponse(request, 404, { status: 404, error: "adres_niet_gevonden" }),
    onSome: (found) =>
      jsonResponse(request, 200, {
        municipalityId: found.rovaId,
        postalCodeFull: postCode,
        postalCodeFullNormalized: postCode,
        street: found.street,
        city: found.city,
        municipality: "Testgemeente",
        koad: "0",
        houseNumber: Number(houseNumber),
        addition: addition === "" ? null : addition.toUpperCase(),
        hasWasteCard: false,
        latLng: { lat: 0, lng: 0 }
      })
  })
}

/** `/api/waste-calendar/year`: that year and the next, as the live API answers for the current year. Unknown: `[]`. */
const calendar = (rova: FakeRova, request: HttpClientRequest.HttpClientRequest, url: URL) => {
  const key = `${param(url, "postalcode")}:${param(url, "houseNumber")}:${param(url, "addition").toUpperCase()}`
  const year = Number(param(url, "year"))
  const list = Option.match(Record.get(rova, key), { onNone: () => [], onSome: (found) => found.entries })
  const inYears = Arr.filter(list, (e) => [String(year), String(year + 1)].includes(e.date.slice(0, 4)))
  return jsonResponse(
    request,
    200,
    Arr.map(inYears, (e, i) => ({
      id: i + 1,
      date: `${e.date}T00:00:00Z`,
      wasteType: { id: 1, code: e.code, title: e.title, icon: "", notificationTitle: "", notificationText: "" },
      isIrregular: false
    }))
  )
}

/**
 * `/api/my-rova/grip/location`: the listed days as `fullSchedule`, the first
 * as `nextDate`; 204 where there is no GRIP-wagen; 500 `ADDRESS_INVALID` for
 * an unknown address.
 */
const grip = (rova: FakeRova, request: HttpClientRequest.HttpClientRequest, url: URL) => {
  const key = `${param(url, "postalCode")}:${param(url, "housenumber")}:${param(url, "addition").toUpperCase()}`
  return Option.match(Record.get(rova, key), {
    onNone: () => jsonResponse(request, 500, { error: "Invalid address", code: "ADDRESS_INVALID" }),
    onSome: (found) =>
      found.grip === undefined
        ? HttpClientResponse.fromWeb(request, new Response(null, { status: 204 }))
        : jsonResponse(request, 200, {
          id: 1,
          title: "Testplein",
          municipalityId: found.rovaId,
          location: { lat: 0, lng: 0 },
          scheduleText: "Zaterdag (oneven weken) 13:00 - 16:00",
          nextDate: found.grip[0] === undefined ? null : { date: found.grip[0], openingHours: "13:00 - 16:00" },
          fullSchedule: found.grip
        })
  })
}

/** Answers like the live API; anything off the three endpoints is a 404 that is not "unknown address". */
export const respond = (rova: FakeRova) => (request: HttpClientRequest.HttpClientRequest, url: URL) =>
  Effect.succeed(
    url.origin !== HOST
      ? jsonResponse(request, 404, { status: 404 })
      : url.pathname === "/api/address"
      ? address(rova, request, url)
      : url.pathname === "/api/waste-calendar/year"
      ? calendar(rova, request, url)
      : url.pathname === "/api/my-rova/grip/location"
      ? grip(rova, request, url)
      : jsonResponse(request, 404, { status: 404 })
  )

/** An `HttpClient` serving the given addresses (the default when none are given). */
export const fakeHttpClient = (rova: FakeRova = defaultRova): HttpClient.HttpClient =>
  HttpClient.make((request, url) => respond(rova)(request, url))
