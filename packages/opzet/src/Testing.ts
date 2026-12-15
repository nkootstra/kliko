/**
 * An in-memory Opzet: an `HttpClient` that answers the three GET endpoints
 * the way the live deployments do (bare JSON arrays, `[]` for anything
 * unknown, every unit at a house number, year calendars that spill a week
 * into their neighbours), from data you give it.
 *
 * `Opzet.layerTest` runs the real SDK on top of it, so tests exercise
 * decoding, matching, year merging and mapping, not a mock of the SDK. Like
 * the live service, each deployment answers only on its own host.
 *
 * The default data uses postcode `0000ZZ`, which no Dutch address has (real
 * postcodes start at 1000), so no real address is ever involved.
 */
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import { PlainDate } from "@kliko/core"
import { deployments } from "./Deployment.ts"

export interface FakeAddress {
  readonly bagid: string
  readonly postcode: string
  readonly huisnummer: number
  readonly huisletter?: string
  readonly toevoeging?: string
  readonly straat?: string
  readonly woonplaats?: string
  /** The CBS code as upstream sends it (a number); left out when not given. */
  readonly gemeenteId?: number
}

export interface FakeStream {
  readonly id: number
  readonly title: string
  readonly icon: string | null
  /** The next pickup upstream reports for the stream, if any. */
  readonly ophaaldatum?: string | null
}

export interface FakeEntry {
  readonly streamId: number
  /** `YYYY-MM-DD`. */
  readonly date: string
}

export interface FakeDeployment {
  /** The deployment's origin, e.g. `https://inzamelkalender.hvcgroep.nl`. */
  readonly host: string
  readonly addresses: ReadonlyArray<FakeAddress>
  /** Streams per BAG id. */
  readonly streams: Readonly<Record<string, ReadonlyArray<FakeStream>>>
  /** Every published pickup per BAG id, across years. */
  readonly calendar: Readonly<Record<string, ReadonlyArray<FakeEntry>>>
  /** The host ignores the year in `kalender/{year}` and returns every entry (Purmerend, Middelburg). */
  readonly ignoresYear?: boolean
}

/** Every `stepDays` days from `start` through `end`. */
export const every = (start: string, stepDays: number, end: string): ReadonlyArray<string> => {
  const first = PlainDate.toEpochDay(PlainDate.PlainDate.make(start))
  const last = PlainDate.toEpochDay(PlainDate.PlainDate.make(end))
  const count = Math.floor((last - first) / stepDays) + 1
  return Arr.makeBy(Math.max(0, count), (i) => PlainDate.fromEpochDay(first + i * stepDays))
}

const entries = (streamId: number, dates: ReadonlyArray<string>): ReadonlyArray<FakeEntry> =>
  Arr.map(dates, (date) => ({ streamId, date }))

/** HVC-like streams: ids are the deployment's own, icons are what the SDK maps. */
export const defaultStreams: ReadonlyArray<FakeStream> = [
  { id: 2, title: "restafval", icon: "restafval" },
  { id: 3, title: "papier en karton", icon: "papier-en-karton" },
  { id: 5, title: "gft & etensresten", icon: "gft" },
  { id: 6, title: "plastic, blik & drinkpakken", icon: "plastic-blik-drinkpak" },
  { id: 10, title: "glas", icon: "glas", ophaaldatum: null },
  { id: 11, title: "grof afval", icon: "grof-restafval", ophaaldatum: null }
]

/**
 * The default calendar for `0000ZZ 1`, published through 2027-12-28:
 * residual every four weeks on Tuesdays, paper every four weeks on Thursdays,
 * garden waste fortnightly on Tuesdays, packaging every four weeks on Tuesdays.
 */
export const defaultCalendar: ReadonlyArray<FakeEntry> = [
  ...entries(2, every("2026-12-15", 28, "2027-12-28")),
  ...entries(3, every("2026-12-10", 28, "2027-12-28")),
  ...entries(5, every("2026-12-08", 14, "2027-12-28")),
  ...entries(6, every("2026-12-01", 28, "2027-12-28"))
]

const hvc = deployments[0]

/** The CBS code upstream would send for the default addresses: HVC's first served municipality. */
const gemeenteId = Number(hvc.served[0]?.code ?? "9999")

/** The first registry deployment (HVC), with addresses at `0000ZZ` in its first served municipality. */
export const defaultData: FakeDeployment = {
  host: hvc.host,
  addresses: [
    { bagid: "0000010000000001", postcode: "0000ZZ", huisnummer: 1, huisletter: "", toevoeging: "", straat: "Teststraat", woonplaats: "Testdorp", gemeenteId },
    { bagid: "0000010000000002", postcode: "0000ZZ", huisnummer: 2, huisletter: "A", toevoeging: "", straat: "Teststraat", woonplaats: "Testdorp", gemeenteId },
    { bagid: "0000010000000003", postcode: "0000ZZ", huisnummer: 2, huisletter: "B", toevoeging: "", straat: "Teststraat", woonplaats: "Testdorp", gemeenteId },
    { bagid: "0000010000000004", postcode: "0000ZZ", huisnummer: 3, huisletter: "", toevoeging: "1", straat: "Teststraat", woonplaats: "Testdorp", gemeenteId }
  ],
  streams: {
    "0000010000000001": defaultStreams,
    "0000010000000002": defaultStreams,
    "0000010000000003": defaultStreams,
    "0000010000000004": defaultStreams
  },
  calendar: {
    "0000010000000001": defaultCalendar,
    "0000010000000002": defaultCalendar,
    "0000010000000003": defaultCalendar,
    "0000010000000004": defaultCalendar
  }
}

/** A JSON response for `request`, as `fetch` would return it. */
export const jsonResponse = (request: HttpClientRequest.HttpClientRequest, status: number, body: unknown) =>
  HttpClientResponse.fromWeb(
    request,
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
  )

/** A raw text response with headers, for HTML pages, malformed bodies and rate limits. */
export const textResponse = (
  request: HttpClientRequest.HttpClientRequest,
  status: number,
  body: string,
  headers: Readonly<Record<string, string>> = { "content-type": "text/html; charset=utf-8" }
) => HttpClientResponse.fromWeb(request, new Response(body, { status, headers }))

/**
 * Which entries a year's calendar returns: the year itself plus a week on
 * either side, the overlap the live API has.
 */
export const yearWindow = (year: number): { readonly from: string; readonly to: string } => ({
  from: `${year - 1}-12-25`,
  to: `${year + 1}-01-07`
})

const addressJson = (address: FakeAddress) => ({
  bagid: address.bagid,
  postcode: address.postcode,
  huisnummer: address.huisnummer,
  huisletter: address.huisletter ?? "",
  toevoeging: address.toevoeging ?? "",
  description: "",
  straat: address.straat ?? "Teststraat",
  woonplaats: address.woonplaats ?? "Testdorp",
  woonplaatsId: 1,
  ...(address.gemeenteId === undefined ? {} : { gemeenteId: address.gemeenteId }),
  latitude: 0,
  longitude: 0
})

const streamJson = (stream: FakeStream) => ({
  id: stream.id,
  parent_id: 0,
  title: stream.title,
  page_title: stream.title,
  menu_title: stream.title,
  icon: stream.icon,
  icon_data: "",
  ophaaldatum: stream.ophaaldatum ?? null
})

const ADDRESS = /^\/adressen\/([^/:]+):([^/]+)$/
const STREAMS = /^\/rest\/adressen\/([^/]+)\/afvalstromen$/
const CALENDAR = /^\/rest\/adressen\/([^/]+)\/kalender\/(\d{4})$/

/** Answers one request against the deployments in `all`. */
export const respond = (all: ReadonlyArray<FakeDeployment>) => (request: HttpClientRequest.HttpClientRequest, url: URL) =>
  Effect.sync(() => {
    const data = all.find((d) => d.host === url.origin)
    const notFound = textResponse(request, 404, "<!DOCTYPE html><html><body>Not Found</body></html>")
    if (data === undefined || request.method !== "GET") return notFound
    const path = decodeURIComponent(url.pathname)

    const address = ADDRESS.exec(path)
    if (address !== null) {
      const [, postcode, number] = address
      return jsonResponse(
        request,
        200,
        data.addresses.filter((a) => a.postcode === postcode && String(a.huisnummer) === number).map(addressJson)
      )
    }

    const streams = STREAMS.exec(path)?.[1]
    if (streams !== undefined) {
      return jsonResponse(request, 200, (data.streams[streams] ?? []).map(streamJson))
    }

    const [, calendarOf, year] = CALENDAR.exec(path) ?? []
    if (calendarOf !== undefined && year !== undefined) {
      const window = yearWindow(Number(year))
      const all = data.calendar[calendarOf] ?? []
      const list = data.ignoresYear === true ? all : all.filter((e) => e.date >= window.from && e.date <= window.to)
      return jsonResponse(request, 200, list.map((e) => ({ afvalstroom_id: e.streamId, ophaaldatum: e.date })))
    }

    return notFound
  })

/** An `HttpClient` backed by the in-memory Opzet. */
export const fakeHttpClient = (...data: ReadonlyArray<FakeDeployment>): HttpClient.HttpClient =>
  HttpClient.make((request, url) => respond(data.length === 0 ? [defaultData] : data)(request, url))
