/**
 * An in-memory Afvalhulp site for tests: the real SDK runs against it, so
 * tests see what the live site does (the session cookie, the form's CSRF
 * token, the redirect after submitting, the two refusal texts, the calendar
 * page's heading, title and Livewire snapshot, the redirect without a
 * session) without the network.
 *
 * It keeps no state: the session cookie holds the address it was given, so
 * two sessions never meet, as on the live site.
 *
 * The default holds a few homes at the postcode `0000ZZ`, which no real
 * address has, in "Teststraat, Testdorp". A postcode none of the homes has
 * (`0001ZZ`, say) is one Afvalhulp does not serve.
 */
import { type AddressRegister, Municipality, PlainDate, Testing as CoreTesting } from "@kliko/core"

const { MunicipalityCode } = Municipality
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import type * as Layer from "effect/Layer"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import { HOST } from "./Config.ts"
import { COMPONENT, NOT_SERVED_MESSAGE, UNKNOWN_ADDRESS_MESSAGE } from "./schemas/Wire.ts"

export interface FakeHome {
  readonly postCode: string
  readonly houseNumber: number
  /** The letter and addition together, as submitted in the "Toevoeging" field (`A`, `2`, `A2`). */
  readonly suffix?: string
  readonly street: string
  readonly town: string
  /** As the page title names it. */
  readonly tenant: string
  /** Products per day. Absent: an address without kerbside collections. */
  readonly days?: Readonly<Record<string, ReadonlyArray<string>>>
  /**
   * Afvalhulp accepts any letter or addition at this number and still names
   * this home (its address list is not the national one).
   */
  readonly acceptsAnySuffix?: boolean
}

/** Every `step` days from `start` through `until`. */
export const every = (start: string, step: number, until: string): ReadonlyArray<string> =>
  Arr.makeBy(
    Math.floor(PlainDate.daysBetween(PlainDate.PlainDate.make(start), PlainDate.PlainDate.make(until)) / step) + 1,
    (i) => PlainDate.addDays(PlainDate.PlainDate.make(start), i * step)
  )

/** Products per day from days per product. */
export const byDay = (streams: Readonly<Record<string, ReadonlyArray<string>>>): Readonly<Record<string, ReadonlyArray<string>>> =>
  Record.map(
    Arr.groupBy(Arr.flatMap(Record.toEntries(streams), ([product, dates]) => Arr.map(dates, (date) => ({ product, date }))), (p) => p.date),
    (group) => Arr.map(group, (p) => p.product)
  )

/** A calendar from January 2026 through December 2027, as Afvalhulp publishes Terneuzen's. */
export const defaultDays: Readonly<Record<string, ReadonlyArray<string>>> = byDay({
  GFT: every("2026-01-02", 14, "2027-12-31"),
  "PMD+": every("2026-01-09", 14, "2027-12-31"),
  Papier: every("2026-01-05", 28, "2027-12-31")
})

export const TENANT = "Gemeente Terneuzen"

const home = (houseNumber: number, extra: Partial<FakeHome> = {}): FakeHome => ({
  postCode: "0000ZZ",
  houseNumber,
  street: "Teststraat",
  town: "Testdorp",
  tenant: TENANT,
  days: defaultDays,
  ...extra
})

/**
 * The default: a home (2), a number with two units (1 A, and 1 B without
 * kerbside collections), a number Afvalhulp accepts with any letter or
 * addition and still names bare (3), a home without kerbside collections (4),
 * a home in another municipality (5), one with a product no rule covers (6),
 * and a flat (7-A) Afvalhulp names but lists no days for while its bare number (7) has days.
 */
export const defaultHomes: ReadonlyArray<FakeHome> = [
  home(2),
  home(1, { suffix: "A" }),
  home(1, { suffix: "B", days: {} }),
  home(3, { acceptsAnySuffix: true }),
  { postCode: "0000ZZ", houseNumber: 4, street: "Teststraat", town: "Testdorp", tenant: TENANT },
  home(5, { tenant: "Gemeente Elders" }),
  home(6, { days: { ...defaultDays, "2027-01-09": ["Kerstbomen"] } }),
  home(7),
  home(7, { suffix: "A", days: {} })
]

/** The form's CSRF token in every fake session. */
export const TOKEN = "faketoken0123456789abcdefABCDEF"

const keyOf = (h: FakeHome) => `${h.postCode}:${h.houseNumber}:${(h.suffix ?? "").toUpperCase()}`

/** The address as Afvalhulp writes it on the calendar page: `Teststraat 1-A, 0000ZZ, Testdorp`. */
export const written = (h: FakeHome): string =>
  `${h.street} ${h.houseNumber}${h.suffix === undefined || h.suffix === "" ? "" : `-${h.suffix}`}, ${h.postCode}, ${h.town}`

const html = (request: HttpClientRequest.HttpClientRequest, status: number, body: string, headers: Record<string, string> = {}) =>
  HttpClientResponse.fromWeb(request, new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8", ...headers } }))

/** The two cookies the live site sets on every answer, each with a comma in its `expires`. */
const cookies = (session: string): Headers => {
  const headers = new Headers()
  headers.append("set-cookie", "XSRF-TOKEN=fake; expires=Fri, 31 Dec 2100 23:59:59 GMT; Max-Age=7200; path=/; secure; samesite=lax")
  headers.append("set-cookie", `afvalhulp_session=${session}; expires=Fri, 31 Dec 2100 23:59:59 GMT; Max-Age=7200; path=/; secure; httponly; samesite=lax`)
  return headers
}

const withCookies = (session: string, headers: Record<string, string>): Headers => {
  const all = cookies(session)
  Object.entries(headers).forEach(([name, value]) => all.set(name, value))
  return all
}

const redirect = (request: HttpClientRequest.HttpClientRequest, location: string, session?: string) =>
  HttpClientResponse.fromWeb(
    request,
    new Response(`<html><head><meta http-equiv="refresh" content="0;url='${location}'" /></head></html>`, {
      status: 302,
      headers: session === undefined
        ? { location, "content-type": "text/html; charset=utf-8" }
        : withCookies(session, { location, "content-type": "text/html; charset=utf-8" })
    })
  )

const requestText = (request: HttpClientRequest.HttpClientRequest): string =>
  Match.value(request.body).pipe(
    Match.tag("Uint8Array", (body) => new TextDecoder().decode(body.body)),
    Match.orElse(() => "")
  )

const sessionOf = (request: HttpClientRequest.HttpClientRequest): string =>
  /(?:^|;\s*)afvalhulp_session=([^;]*)/.exec(request.headers["cookie"] ?? "")?.[1] ?? ""

/** The home a session cookie names, if any. */
const sessionHome = (homes: ReadonlyArray<FakeHome>, request: HttpClientRequest.HttpClientRequest): Option.Option<FakeHome> => {
  const session = sessionOf(request)
  return Arr.findFirst(homes, (h) => session !== "" && encodeURIComponent(keyOf(h)) === session)
}

const escapeHtml = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/'/g, "&#039;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

/** A PHP array as Livewire dehydrates it. */
const php = (value: unknown): unknown => [value, { s: "arr" }]

/** Livewire's `data` for a home's days: by year, month and day. */
export const dehydrate = (days: Readonly<Record<string, ReadonlyArray<string>>>): unknown => {
  const entries = Record.toEntries(days)
  if (entries.length === 0) return php([])
  const years = Arr.groupBy(entries, ([date]) => date.slice(0, 4))
  return php(Record.map(years, (inYear) =>
    php(Record.map(Arr.groupBy(inYear, ([date]) => String(Number(date.slice(5, 7)))), (inMonth) =>
      php(Record.fromEntries(Arr.map(inMonth, ([date, products]) => [
        date,
        php(Arr.map(products, (product) => php({ product, icon: "https://assets.afvalhulp.nl/0.jpeg" })))
      ])))))))
}

/** The calendar page, as the live site writes it (much shortened). */
export const schedulePage = (h: FakeHome, data: unknown = dehydrate(h.days ?? {})): string => {
  const snapshot = {
    data: { selectedYear: 2026, selectedMonth: 12, data, selectedData: php([]), firstDate: null, days: php([]) },
    memo: { id: "x", name: COMPONENT, path: "pickup-schedule", method: "GET", locale: "nl" },
    checksum: "0"
  }
  const other = { data: { currentFlag: "flag-4x3-nl" }, memo: { id: "y", name: "language-switch" }, checksum: "0" }
  return `<!DOCTYPE html><html><head><title>Ledigingsschema – ${h.tenant} – Afvalhulp</title></head><body>` +
    `<div wire:snapshot="${escapeHtml(JSON.stringify(other))}" wire:id="y"></div>` +
    `<div wire:snapshot="${escapeHtml(JSON.stringify(snapshot))}" wire:effects="{&quot;partials&quot;:[]}" wire:id="x" wire:name="${COMPONENT}">` +
    `<div role="region" aria-label="Huidig adres"><p>De onderstaande data heeft betrekking op het adres <b>${escapeHtml(written(h))}</b></p></div>` +
    `<h1>Ledigingsschema</h1>` +
    `<div x-data="{ copied: false, url: '${HOST}/api/v1/ical/00000000-0000-0000-0000-000000000000/calendar.ics' }"></div>` +
    `</div></body></html>`
}

const formPage = (message?: string) =>
  `<!DOCTYPE html><html><head><title>Inloggen met uw adres – Afvalhulp</title></head><body>` +
  `<form method="POST" action="${HOST}/postcode" id="postcode-login-form">` +
  `<input type="hidden" name="_token" value="${TOKEN}" autocomplete="off">` +
  (message === undefined ? "" : `<p class="text-danger-600 text-sm">\n  ${message}\n</p>`) +
  `<input id="postcode" name="postcode"><input id="housenumber" name="housenumber"><input id="addition" name="addition">` +
  `</form></body></html>`

const page200 = (request: HttpClientRequest.HttpClientRequest, body: string) =>
  HttpClientResponse.fromWeb(request, new Response(body, { status: 200, headers: withCookies("fresh", { "content-type": "text/html; charset=utf-8" }) }))

const form = (request: HttpClientRequest.HttpClientRequest) => {
  const session = sessionOf(request)
  return session === "refused-unknown"
    ? page200(request, formPage(UNKNOWN_ADDRESS_MESSAGE))
    : session === "refused-notserved"
    ? page200(request, formPage(NOT_SERVED_MESSAGE))
    : page200(request, formPage())
}

const submit = (homes: ReadonlyArray<FakeHome>, request: HttpClientRequest.HttpClientRequest) => {
  const body = new URLSearchParams(requestText(request))
  // Laravel's answer to a missing session or token: 419, "Page Expired".
  if (sessionOf(request) === "" || body.get("_token") !== TOKEN) return html(request, 419, "Page Expired")
  const [postCode, number, addition] = [body.get("postcode") ?? "", body.get("housenumber") ?? "", (body.get("addition") ?? "").toUpperCase()]
  if (!Arr.some(homes, (h) => h.postCode === postCode)) return redirect(request, `${HOST}/postcode`, "refused-notserved")
  const atNumber = Arr.filter(homes, (h) => h.postCode === postCode && String(h.houseNumber) === number)
  const found = Arr.findFirst(atNumber, (h) => (h.suffix ?? "").toUpperCase() === addition || h.acceptsAnySuffix === true)
  return Option.match(found, {
    onNone: () => redirect(request, `${HOST}/postcode`, "refused-unknown"),
    onSome: (h) => redirect(request, HOST, encodeURIComponent(keyOf(h)))
  })
}

const schedule = (homes: ReadonlyArray<FakeHome>, request: HttpClientRequest.HttpClientRequest) =>
  Option.match(sessionHome(homes, request), {
    onNone: () => redirect(request, `${HOST}/postcode`),
    onSome: (h) => html(request, 200, schedulePage(h))
  })

/** Answers like the live site; anything else is a 404 page. */
export const respond = (homes: ReadonlyArray<FakeHome>) => (request: HttpClientRequest.HttpClientRequest, url: URL) =>
  Effect.succeed(
    url.origin !== HOST
      ? html(request, 404, "not here")
      : url.pathname === "/postcode" && request.method === "POST"
      ? submit(homes, request)
      : url.pathname === "/postcode"
      ? form(request)
      : url.pathname === "/pickup-schedule"
      ? schedule(homes, request)
      : html(request, 404, "not found")
  )

/** An `HttpClient` serving the given homes (the default when none are given). */
export const fakeHttpClient = (homes: ReadonlyArray<FakeHome> = defaultHomes): HttpClient.HttpClient =>
  HttpClient.make((request, url) => respond(homes)(request, url))

export type FakeAfvalhulp = ReadonlyArray<FakeHome>

/** Where the fake register places a home: Terneuzen for the fake's own tenant, elsewhere for any other. */
const municipalityOf = (h: FakeHome) => MunicipalityCode.make(h.tenant === TENANT ? "0715" : "0000")

/** A home as the national register lists it: the suffix split into its letter and addition. */
const registered = (h: FakeHome): AddressRegister.RegisteredAddress => {
  const suffix = (h.suffix ?? "").toUpperCase()
  const letter = /^[A-Z]/.test(suffix) ? suffix.slice(0, 1) : ""
  return {
    houseNumber: String(h.houseNumber),
    houseLetter: letter,
    addition: suffix.slice(letter.length),
    street: h.street,
    city: h.town,
    municipality: municipalityOf(h)
  }
}

/**
 * The national register for the fake: every home Afvalhulp has, and
 * `registerOnly`, real addresses Afvalhulp does not list (the other
 * fields of those are ignored, bar the tenant, which places them).
 */
export const fakeRegister = (
  homes: ReadonlyArray<FakeHome> = defaultHomes,
  registerOnly: ReadonlyArray<FakeHome> = []
): Layer.Layer<AddressRegister.AddressRegister> =>
  CoreTesting.layerRegister(
    Record.map(Arr.groupBy([...homes, ...registerOnly], (h) => h.postCode), Arr.map(registered))
  )
