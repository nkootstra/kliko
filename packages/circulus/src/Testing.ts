/**
 * An in-memory Circulus calendar site for tests: the real SDK runs against
 * it, so tests see what the live site does (the session cookie, the unit
 * list of a number with several, the redirect after choosing one, the
 * calendar page's heading, the failed answer without a session, the
 * calendar file per year) without the network.
 *
 * It keeps no state: the session cookie holds the address it was given, so
 * two sessions never meet, as on the live site.
 *
 * The default holds a few homes at the postcode `0000ZZ`, which no real
 * address has, in "Teststraat, Testdorp".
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
import { HOST } from "./Config.ts"
import { UNKNOWN_ADDRESS_MESSAGE } from "./schemas/Wire.ts"

export interface FakeHome {
  readonly postCode: string
  readonly houseNumber: number
  readonly houseLetter?: string
  readonly addition?: string
  readonly street: string
  /** In capitals, as Circulus writes it in the unit list. */
  readonly town: string
  /** Circulus's number for the municipality (see `Registry.ts`). */
  readonly municipalityId: number
  readonly municipality: string
  /** Days per Circulus code. Absent: a home with shared containers only, answered without `garbage`. */
  readonly streams?: Readonly<Record<string, ReadonlyArray<string>>>
  /**
   * Years Circulus has not published, though the JSON lists days in them. As on
   * the live site, their calendar file holds another year's days instead.
   */
  readonly unpublished?: ReadonlyArray<number>
}

/** Every `step` days from `start` through `until`. */
export const every = (start: string, step: number, until: string): ReadonlyArray<string> =>
  Arr.makeBy(
    Math.floor(PlainDate.daysBetween(PlainDate.PlainDate.make(start), PlainDate.PlainDate.make(until)) / step) + 1,
    (i) => PlainDate.addDays(PlainDate.PlainDate.make(start), i * step)
  )

/** A calendar from December 2026 through 2027, as Circulus publishes them. */
export const defaultStreams: Readonly<Record<string, ReadonlyArray<string>>> = {
  REST: every("2026-12-17", 28, "2027-12-31"),
  GFT: every("2026-12-14", 14, "2027-12-31"),
  PMD: every("2026-12-15", 14, "2027-12-31"),
  PAP: every("2026-12-22", 28, "2027-12-31"),
  KERST: ["2027-01-09"],
  BESTAFR: ["2027-02-10"]
}

const bare = (houseNumber: number, extra: Partial<FakeHome> = {}): FakeHome => ({
  postCode: "0000ZZ",
  houseNumber,
  street: "Teststraat",
  town: "TESTDORP",
  municipalityId: 2,
  municipality: "Apeldoorn",
  ...extra
})
const home = (houseNumber: number, extra: Partial<FakeHome> = {}): FakeHome => bare(houseNumber, { streams: defaultStreams, ...extra })

/**
 * The default: a home, a number with two units (1 A and 1 B), a home Circulus
 * holds as one unit (3, without the letter PDOK may have), a flat with shared
 * containers (4), and a home in a municipality Circulus does not serve here (5).
 */
export const defaultHomes: ReadonlyArray<FakeHome> = [
  home(2),
  home(1, { houseLetter: "A" }),
  home(1, { houseLetter: "B" }),
  home(3),
  bare(4),
  home(5, { municipalityId: 99, municipality: "Elders" })
]

const suffixOf = (h: FakeHome) => `${h.houseLetter ?? ""}${h.addition ?? ""}`.toUpperCase()
const keyOf = (h: FakeHome) => `${h.postCode}:${h.houseNumber}:${suffixOf(h)}`

/** The address as Circulus writes it: `Teststraat 1 A 2, 0000ZZ TESTDORP`. */
export const written = (h: FakeHome, town: string = h.town): string =>
  `${h.street} ${[String(h.houseNumber), h.houseLetter, h.addition].filter((p) => p !== undefined && p !== "").join(" ")}, ${h.postCode} ${town}`

const json = (request: HttpClientRequest.HttpClientRequest, status: number, body: unknown, headers: Record<string, string> = {}) =>
  HttpClientResponse.fromWeb(
    request,
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", ...headers } })
  )

const html = (request: HttpClientRequest.HttpClientRequest, status: number, body: string, headers: Record<string, string> = {}) =>
  HttpClientResponse.fromWeb(request, new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8", ...headers } }))

const redirect = (request: HttpClientRequest.HttpClientRequest, location: string, cookie?: string) =>
  HttpClientResponse.fromWeb(
    request,
    new Response(null, {
      status: 302,
      headers: { location, ...(cookie === undefined ? {} : { "set-cookie": `CB_SESSION=${cookie}; Path=/; HttpOnly` }) }
    })
  )

const requestText = (request: HttpClientRequest.HttpClientRequest): string =>
  Match.value(request.body).pipe(
    Match.tag("Uint8Array", (body) => new TextDecoder().decode(body.body)),
    Match.orElse(() => "")
  )

/** The home a session cookie names, if any. */
const sessionHome = (homes: ReadonlyArray<FakeHome>, request: HttpClientRequest.HttpClientRequest): Option.Option<FakeHome> => {
  const cookie = /(?:^|;\s*)CB_SESSION=([^;]*)/.exec(request.headers["cookie"] ?? "")?.[1] ?? ""
  return Arr.findFirst(homes, (h) => cookie !== "" && encodeURIComponent(keyOf(h)) === cookie)
}

const register = (homes: ReadonlyArray<FakeHome>, request: HttpClientRequest.HttpClientRequest) => {
  const body = /"zipCode":"([^"]*)","number":"([^"]*)"/.exec(requestText(request))
  const units = Arr.filter(homes, (h) => body !== null && h.postCode === body[1] && String(h.houseNumber) === body[2])
  const [only] = units
  if (only === undefined) return json(request, 200, { success: false, flashMessage: UNKNOWN_ADDRESS_MESSAGE })
  if (units.length === 1) {
    return json(request, 200, {
      success: true,
      flashMessage: "",
      showUrl: "/afvalkalender/",
      customData: {
        number: String(only.houseNumber),
        zipCode: only.postCode,
        objectCode: "0",
        street: only.street,
        addressType: "H",
        municipality: only.municipality,
        designationCode: "0",
        arisId: "0",
        residence: only.town
      }
    }, { "set-cookie": `CB_SESSION=${encodeURIComponent(keyOf(only))}; Path=/; HttpOnly` })
  }
  return json(request, 200, {
    success: true,
    flashMessage: "",
    customData: {
      modalTitle: "Kies uw adres",
      modalBody: "",
      addresses: Arr.map(units, (h) => ({
        address: written(h),
        authenticationUrl: `/authenticate/zipcode/${encodeURIComponent(keyOf(h))}`
      }))
    }
  })
}

const page = (homes: ReadonlyArray<FakeHome>, request: HttpClientRequest.HttpClientRequest) =>
  Option.match(sessionHome(homes, request), {
    onNone: () => redirect(request, `${HOST}/uw-adres?returnUrl=x`),
    onSome: (h) =>
      html(
        request,
        200,
        `<html><body><h1>Welkom bij uw persoonlijke afvalkalender</h1><div class="kalenderWrap"><h3>Kalender: <span>${
          written(h, "Testdorp")
        }</span></h3><div id="waste-calendar" data-url="/afvalkalender.json" data-municipality-id="${h.municipalityId}"></div></div></body></html>`
      )
  })

const calendar = (homes: ReadonlyArray<FakeHome>, request: HttpClientRequest.HttpClientRequest, url: URL) =>
  Option.match(sessionHome(homes, request), {
    onNone: () => json(request, 200, { success: false, flashMessage: "Er heeft zich een onverwachte fout voorgedaan" }),
    onSome: (h) => {
      const [from, till] = [url.searchParams.get("from") ?? "", url.searchParams.get("till") ?? ""]
      const garbage = h.streams === undefined ? {} : {
        garbage: Arr.map(Record.toEntries(h.streams), ([code, dates]) => ({
          code,
          dates: Arr.filter(dates, (d) => d >= from && d <= till)
        }))
      }
      return json(request, 200, {
        success: true,
        flashMessage: "",
        customData: { id: 1, status: 200, response: { holidays: [], ...garbage } }
      })
    }
  })

const exported = (homes: ReadonlyArray<FakeHome>, request: HttpClientRequest.HttpClientRequest, url: URL) =>
  Option.match(sessionHome(homes, request), {
    onNone: () => redirect(request, "/login"),
    onSome: (h) => {
      const asked = url.searchParams.get("year") ?? ""
      // An unpublished year falls back to another year's days, as the live site does.
      const year = Arr.contains(h.unpublished ?? [], Number(asked)) ? String(Number(asked) - 1) : asked
      const days = Arr.flatMap(
        Record.toEntries(h.streams ?? {}),
        ([code, dates]) => Arr.map(Arr.filter(dates, (d) => d.startsWith(`${year}-`)), (d) => ({ code, d }))
      )
      const events = Arr.map(days, ({ code, d }) =>
        `BEGIN:VEVENT\r\nDTSTART;VALUE=DATE:${d.replace(/-/g, "")}\r\nSUMMARY:${code} wordt opgehaald\r\nEND:VEVENT\r\n`).join("")
      return HttpClientResponse.fromWeb(
        request,
        new Response(`BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${events}END:VCALENDAR\r\n`, {
          status: 200,
          headers: { "content-type": "text/calendar; charset=utf-8" }
        })
      )
    }
  })

/** Answers like the live site; anything else is a 404 page. */
export const respond = (homes: ReadonlyArray<FakeHome>) => (request: HttpClientRequest.HttpClientRequest, url: URL) =>
  Effect.succeed(
    url.origin !== HOST
      ? html(request, 404, "not here")
      : request.method === "POST" && url.pathname === "/register/zipcode.json"
      ? register(homes, request)
      : url.pathname.startsWith("/authenticate/zipcode/")
      ? redirect(request, "https://www.circulus.nl/api/visitor.php?id=0", url.pathname.slice("/authenticate/zipcode/".length))
      : url.pathname === "/afvalkalender/"
      ? page(homes, request)
      : url.pathname === "/afvalkalender.json"
      ? calendar(homes, request, url)
      : url.pathname === "/afvalkalender.ics"
      ? exported(homes, request, url)
      : html(request, 404, "not found")
  )

/** An `HttpClient` serving the given homes (the default when none are given). */
export const fakeHttpClient = (homes: ReadonlyArray<FakeHome> = defaultHomes): HttpClient.HttpClient =>
  HttpClient.make((request, url) => respond(homes)(request, url))

export type FakeCirculus = ReadonlyArray<FakeHome>
