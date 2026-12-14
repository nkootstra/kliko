/**
 * An in-memory Afvalinfolijn for tests: the real SDK runs against it, so
 * tests see what the live API does (one `POST /` per command, HTTP 200 with a
 * `ResponseCode` either way, the exact unit asked for or no row, a bare
 * number's own row only, a rolling window of days that runs into the year
 * after next) without the network.
 *
 * The default holds a few addresses in Teststraat, Testdorp at the postcodes
 * `0000ZZ` (on GSD's municipality 42, as Bergen (L)) and `0001ZZ` (57, as
 * Oosterhout, which spells its postcodes with a space), which no real
 * address has.
 */
import { PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"
import { HOST } from "./Config.ts"

export interface FakeStream {
  readonly id: number
  readonly name: string
}

export interface FakeDay {
  readonly date: string
  /** The stream's id in its municipality. */
  readonly stream: number
}

export interface FakeAddress {
  /** GSD's address id. */
  readonly id: number
  /** As the API spells it: `0000ZZ` or `0000 ZZ`. */
  readonly postCode: string
  readonly houseNumber: string
  readonly houseLetter: string
  readonly addition: string
  readonly street: string
  readonly city: string
  readonly days: ReadonlyArray<FakeDay>
}

export interface FakeMunicipality {
  readonly name: string
  readonly streams: ReadonlyArray<FakeStream>
  readonly addresses: ReadonlyArray<FakeAddress>
}

/** Municipalities by GSD's id (`adm_id`). */
export type FakeAfvalinfolijn = Readonly<Record<string, FakeMunicipality>>

/** Every `step` days from `start` through `until`. */
export const every = (start: string, step: number, until: string): ReadonlyArray<string> =>
  Arr.makeBy(
    Math.floor(PlainDate.daysBetween(PlainDate.PlainDate.make(start), PlainDate.PlainDate.make(until)) / step) + 1,
    (i) => PlainDate.addDays(PlainDate.PlainDate.make(start), i * step)
  )

const of = (stream: number, dates: ReadonlyArray<string>): ReadonlyArray<FakeDay> => Arr.map(dates, (date) => ({ date, stream }))

/** Bergen (L)'s streams, with GSD's ids. */
export const BERGEN_STREAMS: ReadonlyArray<FakeStream> = [
  { id: 69356, name: "Restafval" },
  { id: 69357, name: "GFT+E afval" },
  { id: 71716, name: "PMD afval" },
  { id: 72796, name: "Oud papier" },
  { id: 70001, name: "KCA" }
]

/**
 * A home's window as the API gives it on 14 December 2026: from that day to
 * mid-January 2028. Residual waste every 4 weeks, GFT+E and PMD every 2,
 * paper one last time in December 2026 (it ends with 2026), KCA once in June.
 */
export const bergenDays: ReadonlyArray<FakeDay> = [
  ...of(69356, every("2027-01-02", 28, "2028-01-15")),
  ...of(69357, every("2026-12-16", 14, "2028-01-12")),
  ...of(71716, every("2026-12-14", 14, "2028-01-10")),
  ...of(72796, ["2026-12-18"]),
  ...of(70001, ["2027-06-12"])
]

/** Oosterhout's streams, with GSD's ids. */
export const OOSTERHOUT_STREAMS: ReadonlyArray<FakeStream> = [
  { id: 72873, name: "Fijn huishoudelijk restafval" },
  { id: 72874, name: "Groente, fruit en tuinafval" },
  { id: 72875, name: "Plastic, Blik en Drankenkartons" },
  { id: 72876, name: "Papier" }
]

export const oosterhoutDays: ReadonlyArray<FakeDay> = [
  ...of(72873, every("2026-12-17", 28, "2028-01-13")),
  ...of(72874, every("2026-12-15", 14, "2028-01-11")),
  ...of(72875, every("2026-12-22", 14, "2028-01-11")),
  ...of(72876, every("2026-12-23", 28, "2028-01-12"))
]

const at = (id: number, postCode: string, houseNumber: string, suffix: { readonly houseLetter?: string; readonly addition?: string }, days: ReadonlyArray<FakeDay>): FakeAddress => ({
  id,
  postCode,
  houseNumber,
  houseLetter: suffix.houseLetter ?? "",
  addition: suffix.addition ?? "",
  street: "Teststraat",
  city: "Testdorp",
  days
})

/**
 * The default: in "Bergen" (42) a home at 1, a unit 2A, the bare number 3
 * (with no unit 3B), a unit 4A-2 and a flat with shared containers at 5; in
 * "Oosterhout" (57) a home at 1.
 */
export const defaultAfvalinfolijn: FakeAfvalinfolijn = {
  "42": {
    name: "Bergen (L)",
    streams: BERGEN_STREAMS,
    addresses: [
      at(1001, "0000ZZ", "1", {}, bergenDays),
      at(1002, "0000ZZ", "2", { houseLetter: "A" }, bergenDays),
      at(1003, "0000ZZ", "3", {}, bergenDays),
      at(1004, "0000ZZ", "4", { houseLetter: "A", addition: "2" }, bergenDays),
      at(1005, "0000ZZ", "5", {}, [])
    ]
  },
  "57": {
    name: "Oosterhout",
    streams: OOSTERHOUT_STREAMS,
    addresses: [at(2001, "0001 ZZ", "1", {}, oosterhoutDays)]
  }
}

/** A JSON response. */
export const jsonResponse = (request: HttpClientRequest.HttpClientRequest, status: number, body: unknown) =>
  HttpClientResponse.fromWeb(
    request,
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8" } })
  )

const requestText = (request: HttpClientRequest.HttpClientRequest): string =>
  Match.value(request.body).pipe(
    Match.tag("Uint8Array", (body) => new TextDecoder().decode(body.body)),
    Match.orElse(() => "")
  )

const FakeRequest = Schema.fromJsonString(Schema.Struct({
  Request: Schema.Struct({
    cmd: Schema.Int,
    info: Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Number]))
  })
}))

const squash = (text: string) => text.replace(/[\s-]/g, "").toUpperCase()

const ok = (what: string, count: number) => ({ ResponseCode: "00", ResponseMessage: `OK, ${count} ${what} toegevoegd` })

const field = (info: Readonly<Record<string, string | number>>, name: string): string => String(info[name] ?? "")

const municipalityOf = (fake: FakeAfvalinfolijn, info: Readonly<Record<string, string | number>>) =>
  Record.get(fake, field(info, "adm_id"))

const addressOf = (fake: FakeAfvalinfolijn, info: Readonly<Record<string, string | number>>) =>
  Option.flatMap(municipalityOf(fake, info), (m) => Arr.findFirst(m.addresses, (a) => String(a.id) === field(info, "adr_id")))

/** Command 1: the unit asked for (number, then letter and addition after spaces), or no row. */
const addresses = (fake: FakeAfvalinfolijn, info: Readonly<Record<string, string | number>>) => {
  const [number = "", ...suffix] = field(info, "adr_huisnr").trim().split(/\s+/)
  const rows = Arr.flatMap(Record.toEntries(fake), ([admId, m]) =>
    Arr.map(
      Arr.filter(m.addresses, (a) =>
        squash(a.postCode) === squash(field(info, "adr_postcode")) && a.houseNumber === number &&
        squash(`${a.houseLetter}${a.addition}`) === squash(suffix.join(""))),
      (a) => ({
        adm_id: Number(admId),
        adm_name: m.name,
        adr_aanduiding: "",
        adr_huisletter: a.houseLetter,
        adr_huisnummer: a.houseNumber,
        adr_id: a.id,
        adr_plaats: a.city,
        adr_postcode: a.postCode,
        adr_straat: a.street,
        adr_toevoeging: a.addition
      })
    ))
  return { response: ok("adressen", rows.length), adressen: rows }
}

/** Command 3: the municipality's streams; none for an id the platform does not have. */
const streams = (fake: FakeAfvalinfolijn, info: Readonly<Record<string, string | number>>) => {
  const list = Option.match(municipalityOf(fake, info), { onNone: () => [], onSome: (m) => m.streams })
  return {
    response: ok("afvalstromen", list.length),
    afvalstromen: Arr.map(list, (s) => ({ fra_id: s.id, fra_name: s.name, fra_icon: "fa-trash-alt", fra_volgorde: 0 }))
  }
}

/** Command 4: the address's days; none for ids the platform does not have. */
const days = (fake: FakeAfvalinfolijn, info: Readonly<Record<string, string | number>>) => {
  const list = Option.match(addressOf(fake, info), { onNone: () => [], onSome: (a) => a.days })
  return {
    response: ok("inzameldagen", list.length),
    inzameldagen: Arr.map(list, (d, i) => ({ ID: i + 1, IdGekoppeld: 0, RouteId: 1, Zone: "R", fra_id: d.stream, rtd_datum: `${d.date}T00:00:00` }))
  }
}

/**
 * Answers like the live API: a body it cannot read is still HTTP 200, with
 * `ResponseCode` 404. Any other host or path is a plain 404.
 */
export const respond = (fake: FakeAfvalinfolijn) => (request: HttpClientRequest.HttpClientRequest, url: URL) =>
  Effect.succeed(url.origin !== HOST || url.pathname !== "/" ? jsonResponse(request, 404, { message: "Not Found" }) : Option.match(
    request.method === "POST" ? Schema.decodeUnknownOption(FakeRequest)(requestText(request)) : Option.none(),
    {
      onNone: () => jsonResponse(request, 200, { response: { ResponseCode: "404", ResponseMessage: "No valid data in request" } }),
      onSome: ({ Request: { cmd, info } }) =>
        jsonResponse(
          request,
          200,
          cmd === 1
            ? addresses(fake, info)
            : cmd === 3
            ? streams(fake, info)
            : cmd === 4
            ? days(fake, info)
            : { request: { cmd, info } }
        )
    }
  ))

/** An `HttpClient` serving the given municipalities (the default when none are given). */
export const fakeHttpClient = (fake: FakeAfvalinfolijn = defaultAfvalinfolijn): HttpClient.HttpClient =>
  HttpClient.make((request, url) => respond(fake)(request, url))
