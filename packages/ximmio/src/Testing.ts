/**
 * An in-memory Ximmio: an `HttpClient` that answers `FetchAdress` and
 * `GetCalendar` the way the live API does (envelope, `status`, message codes,
 * letter-as-prefix matching, inclusive date ranges), from data you give it.
 *
 * `Ximmio.layerTest` runs the real SDK on top of it, so tests exercise
 * encoding, decoding and selection, not a mock of the SDK. Like the live
 * service, each tenant answers only on its own host and with its own company
 * code; anything else is rejected with code 164.
 *
 * The default data uses postcode `0000ZZ`, which no Dutch address has (real
 * postcodes start at 1000), so no real address is ever involved.
 */
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { PlainDate } from "@kliko/core"
import * as Wire from "./schemas/Wire.ts"
import { tenants } from "./Tenant.ts"

export interface FakeAddress {
  readonly uniqueId: string
  readonly postCode: string
  readonly houseNumber: string
  readonly houseLetter?: string
  readonly addition?: string
  readonly street: string
  readonly city: string
}

export interface FakeSchedule {
  readonly code: number
  readonly text: string
  /** `YYYY-MM-DD`. */
  readonly dates: ReadonlyArray<string>
}

export interface FakeData {
  readonly host: string
  readonly companyCode: string
  readonly addresses: ReadonlyArray<FakeAddress>
  readonly calendars: Readonly<Record<string, ReadonlyArray<FakeSchedule>>>
}

const every = (start: string, stepDays: number, end: string): ReadonlyArray<string> => {
  const first = PlainDate.toEpochDay(PlainDate.PlainDate.make(start))
  const last = PlainDate.toEpochDay(PlainDate.PlainDate.make(end))
  const count = Math.floor((last - first) / stepDays) + 1
  return Array.from({ length: Math.max(0, count) }, (_, i) => PlainDate.fromEpochDay(first + i * stepDays))
}

/**
 * The default schedule for `0000ZZ 1`, December 2026 to June 2027:
 * GREY every four weeks on Fridays (New Year's Day moved to Saturday 2 January),
 * GREEN fortnightly on Mondays, PAPER every four weeks on Wednesdays,
 * PACKAGES every four weeks on Fridays, TREE once in January.
 */
export const defaultSchedule: ReadonlyArray<FakeSchedule> = [
  { code: 0, text: "GREY", dates: every("2026-12-04", 28, "2027-06-30").map((d) => (d === "2027-01-01" ? "2027-01-02" : d)) },
  { code: 1, text: "GREEN", dates: every("2026-12-07", 14, "2027-06-30") },
  { code: 2, text: "PAPER", dates: every("2026-12-16", 28, "2027-06-30") },
  { code: 6, text: "TREE", dates: ["2027-01-09"] },
  { code: 10, text: "PACKAGES", dates: every("2026-12-11", 28, "2027-06-30") }
]

const twenteMilieu = tenants[0]

/** Twente Milieu's tenant, with addresses at `0000ZZ`. */
export const defaultData: FakeData = {
  host: twenteMilieu.host,
  companyCode: twenteMilieu.companyCode,
  addresses: [
    { uniqueId: "1000000001", postCode: "0000ZZ", houseNumber: "1", street: "Teststraat", city: "Testdorp" },
    { uniqueId: "1000000002", postCode: "0000ZZ", houseNumber: "2", houseLetter: "A", addition: "1", street: "Teststraat", city: "Testdorp" },
    { uniqueId: "1000000003", postCode: "0000ZZ", houseNumber: "2", houseLetter: "A", addition: "2", street: "Teststraat", city: "Testdorp" },
    { uniqueId: "1000000004", postCode: "0000ZZ", houseNumber: "2", houseLetter: "B", addition: "1", street: "Teststraat", city: "Testdorp" }
  ],
  calendars: {
    "1000000001": defaultSchedule,
    "1000000002": defaultSchedule.filter((s) => s.text !== "GREY"),
    "1000000003": defaultSchedule.filter((s) => s.text !== "GREY"),
    "1000000004": defaultSchedule.filter((s) => s.text !== "GREY")
  }
}

const envelopeJson = (status: boolean, messageCode: number, dataList: ReadonlyArray<unknown> | null) => ({
  userMessage: { type: null, messageCode: 0, description: null },
  ExtraOption: { $type: "System.Dynamic.ExpandoObject, System.Core" },
  dataList,
  intDataList: null,
  data: status ? null : false,
  status,
  messageCode,
  pdfResponse: null,
  token: null,
  ID: null,
  invalidParameters: null,
  total: 0,
  messageToString: null
})

const addressJson = (address: FakeAddress, index: number) => ({
  ID: 800000 + index,
  UniqueId: address.uniqueId,
  Street: address.street,
  HouseNumber: address.houseNumber,
  HouseLetter: address.houseLetter ?? " ",
  HouseNumberAddition: address.addition ?? " ",
  HouseNumberIndication: " ",
  ZipCode: address.postCode,
  City: address.city,
  Community: address.city,
  AddressType: "",
  Latitude: null,
  Longitude: null
})

/** A JSON response for `request`, as `fetch` would return it. */
export const jsonResponse = (request: HttpClientRequest.HttpClientRequest, status: number, body: unknown) =>
  HttpClientResponse.fromWeb(
    request,
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8" } })
  )

/** A raw text response, for malformed-body tests. */
export const textResponse = (request: HttpClientRequest.HttpClientRequest, status: number, body: string) =>
  HttpClientResponse.fromWeb(request, new Response(body, { status, headers: { "content-type": "text/plain" } }))

const requestText = (request: HttpClientRequest.HttpClientRequest): string =>
  Match.value(request.body).pipe(
    Match.tag("Uint8Array", (body) => new TextDecoder().decode(body.body)),
    Match.orElse(() => "")
  )

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

const tenantAt = (all: ReadonlyArray<FakeData>, url: URL, companyCode: string): FakeData | undefined =>
  all.find((data) => data.companyCode === companyCode && data.host === url.origin)

/** Answers one request against the tenants in `all`. */
export const respond = (all: ReadonlyArray<FakeData>) => (request: HttpClientRequest.HttpClientRequest, url: URL) =>
  Effect.gen(function*() {
    const rejected = (code: number) => jsonResponse(request, 200, envelopeJson(false, code, null))
    if (request.method !== "POST") {
      return jsonResponse(request, 405, { Message: `The requested resource does not support http method '${request.method}'.` })
    }
    const text = requestText(request)

    if (url.pathname.endsWith("/FetchAdress")) {
      const body = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Wire.FetchAddressRequest))(text).pipe(Effect.option)
      if (Option.isNone(body)) return rejected(163)
      const { postCode, houseNumber, houseLetter, companyCode } = body.value
      const data = tenantAt(all, url, companyCode)
      if (data === undefined) return rejected(164)
      if (postCode === "" || houseNumber === "") return rejected(102)
      const letter = houseLetter.trim().toUpperCase()
      const matches = data.addresses.flatMap((address, index) =>
        address.postCode === postCode && address.houseNumber === houseNumber &&
          (letter === "" || (address.houseLetter ?? "") === letter)
          ? [addressJson(address, index)]
          : []
      )
      return jsonResponse(request, 200, envelopeJson(true, 107, matches))
    }

    if (url.pathname.endsWith("/GetCalendar")) {
      const body = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Wire.GetCalendarRequest))(text).pipe(Effect.option)
      if (Option.isNone(body)) return rejected(163)
      const { uniqueAddressID, companyCode, startDate, endDate } = body.value
      const data = tenantAt(all, url, companyCode)
      if (data === undefined) return rejected(164)
      if (!ISO_DATE.test(startDate) || !ISO_DATE.test(endDate)) return rejected(103)
      const schedules = data.calendars[uniqueAddressID] ?? []
      const entries = schedules.flatMap((schedule) => {
        const dates = schedule.dates.filter((date) => date >= startDate && date <= endDate)
        return dates.length === 0 ? [] : [{
          pickupDates: dates.map((date) => `${date}T00:00:00`),
          pickupType: schedule.code,
          _pickupType: schedule.code,
          _pickupTypeText: schedule.text,
          description: null
        }]
      })
      return jsonResponse(request, 200, envelopeJson(true, 107, entries))
    }

    const name = url.pathname.split("/").pop() ?? ""
    return jsonResponse(request, 404, {
      Message: `No HTTP resource was found that matches the request URI '${url.toString()}'.`,
      MessageDetail: `No type was found that matches the controller named '${name}'.`
    })
  })

/** An `HttpClient` backed by the in-memory Ximmio. */
export const fakeHttpClient = (...data: ReadonlyArray<FakeData>): HttpClient.HttpClient =>
  HttpClient.make((request, url) => respond(data.length === 0 ? [defaultData] : data)(request, url))
