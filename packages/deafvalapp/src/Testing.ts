/**
 * An in-memory DeAfvalApp data service and address register, for tests.
 *
 * The data service answers like the live one (December 2026): plain text, a
 * line per stream and year (`GFT;14-12-2026;28-12-2026;`), no content type;
 * an address it does not know gets an empty 200, the same as a home without
 * kerbside pickups. The register lists the addresses under each postcode, as
 * PDOK does. Every address is on the fake postcode `0000ZZ` (real postcodes
 * start at 1000), in Teststraat, Testdorp.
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
import { HOST, SERVLET_PATH } from "./Config.ts"

/** One collection: a code and a `YYYY-MM-DD` day. */
export interface FakeEntry {
  readonly code: string
  readonly date: string
}

export interface FakeDeAfvalApp {
  /** What the data service lists, by `postcode:number:huisnrtoev` (the letter and addition together, `A2`). */
  readonly schedules: Readonly<Record<string, ReadonlyArray<FakeEntry>>>
  /** What the register lists, by postcode. */
  readonly register: Readonly<Record<string, ReadonlyArray<AddressRegister.RegisteredAddress>>>
}

/** Every `step` days from `start` through `until`. */
export const every = (start: string, step: number, until: string): ReadonlyArray<string> =>
  Arr.makeBy(
    Math.floor(PlainDate.daysBetween(PlainDate.PlainDate.make(start), PlainDate.PlainDate.make(until)) / step) + 1,
    (i) => PlainDate.addDays(PlainDate.PlainDate.make(start), i * step)
  )

const of = (code: string, dates: ReadonlyArray<string>): ReadonlyArray<FakeEntry> => Arr.map(dates, (date) => ({ code, date }))

/**
 * A Helmond-style home's 2026 and 2027: residual waste every 2 weeks in 2026
 * and every 4 in 2027 (the pilot), GFT and PMD every 2 weeks on the same day,
 * paper every 4 weeks, the Christmas tree round in January.
 */
export const defaultEntries: ReadonlyArray<FakeEntry> = [
  ...of("REST", [...every("2026-01-05", 14, "2026-12-21"), ...every("2027-01-04", 28, "2027-12-31")]),
  ...of("GFT", every("2026-01-12", 14, "2027-12-31")),
  ...of("PMD", every("2026-01-12", 14, "2027-12-31")),
  ...of("PAPIER", every("2026-01-08", 28, "2027-12-31")),
  ...of("KERSTBOOM", ["2026-01-10", "2027-01-09"])
]

/**
 * The default: Teststraat 1, 2A and 4A-2 have this calendar; 2, 3 and 4 are
 * in the register but DeAfvalApp lists nothing for them (shared containers).
 */
export const defaultDeAfvalApp: FakeDeAfvalApp = {
  schedules: {
    "0000ZZ:1:": defaultEntries,
    "0000ZZ:2:A": defaultEntries,
    "0000ZZ:4:A2": defaultEntries
  },
  register: { "0000ZZ": CoreTesting.testAddresses }
}

const param = (url: URL, name: string) => url.searchParams.get(name) ?? ""

/** `dd-mm-yyyy`, as the data service writes a day. */
const dutchDay = (date: string) => `${date.slice(8, 10)}-${date.slice(5, 7)}-${date.slice(0, 4)}`

/** The body for a list: one line per code and year, as Helmond's answers come. */
export const render = (list: ReadonlyArray<FakeEntry>): string =>
  Arr.map(
    Record.toEntries(Arr.groupBy(list, (e) => `${e.code}|${e.date.slice(0, 4)}`)),
    ([key, group]) => `${key.split("|")[0]};${Arr.map(group, (e) => dutchDay(e.date)).join(";")};`
  ).join("\n")

const textResponse = (request: HttpClientRequest.HttpClientRequest, status: number, body: string) =>
  HttpClientResponse.fromWeb(request, new Response(body, { status }))

/** `DataServiceServlet?service=OPHAALSCHEMA`, as the live service answers it: unknown addresses get an empty 200. */
const schedule = (fake: FakeDeAfvalApp, request: HttpClientRequest.HttpClientRequest, url: URL) => {
  const key = `${param(url, "postcode").replace(/\s+/g, "").toUpperCase()}:${param(url, "huisnr")}:${param(url, "huisnrtoev").toUpperCase()}`
  return textResponse(request, 200, render(Option.getOrElse(Record.get(fake.schedules, key), () => [])))
}

/** Answers like the live service; anything else is a plain 404. */
export const respond = (fake: FakeDeAfvalApp) => (request: HttpClientRequest.HttpClientRequest, url: URL) =>
  Effect.succeed(
    url.origin === HOST && url.pathname === SERVLET_PATH && param(url, "service") === "OPHAALSCHEMA"
      ? schedule(fake, request, url)
      : textResponse(request, 404, "Not Found")
  )

/** An `HttpClient` serving the given addresses (the default when none are given). */
export const fakeHttpClient = (fake: FakeDeAfvalApp = defaultDeAfvalApp): HttpClient.HttpClient =>
  HttpClient.make((request, url) => respond(fake)(request, url))

/** The in-memory register for the given addresses. */
export const fakeRegister = (fake: FakeDeAfvalApp = defaultDeAfvalApp): Layer.Layer<AddressRegister.AddressRegister> =>
  CoreTesting.layerRegister(fake.register)
