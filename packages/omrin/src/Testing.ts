/**
 * An in-memory Omrin site for tests: the real SDK runs against it, so tests
 * see what the live site does (the address lookup and its padded suffix, the
 * form's tokens bound to a cookie, the redirect after sending it, the session
 * cookie, the result page with its year tabs, its download links naming the
 * address sent, and the empty page for an address Omrin does not know)
 * without the network.
 *
 * It keeps no state: the cookies hold what was sent, so two sessions never
 * meet, as on the live site.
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
import * as Schema from "effect/Schema"
import { CALENDAR_PATH, HOST } from "./Config.ts"

export interface FakeHome {
  readonly postCode: string
  readonly houseNumber: number
  readonly houseLetter?: string
  readonly addition?: string
  readonly street: string
  /** In capitals, as Omrin's lookup writes it. */
  readonly city: string
  /** Days per year and stream name; a stream with no days is listed without any. */
  readonly years: Readonly<Record<string, Readonly<Record<string, ReadonlyArray<string>>>>>
  /** Days shown with Omrin's `*` (a moved day). */
  readonly moved?: ReadonlyArray<string>
  /** Notes (tooltips, as HTML) per stream name, over {@link NOTES}; an empty note means no tooltip. */
  readonly notes?: Readonly<Record<string, string>>
  /** Known to the lookup, but the form gives Omrin's "unknown address" page (seen in Eemsdelta and Heerenveen). */
  readonly calendarUnknown?: boolean
  /** For a home with no letter or addition: the blanks the lookup writes as its suffix, which the result page echoes as none (seen in Nunspeet). */
  readonly blankSuffix?: string
}

/** Omrin's notes per stream, in its own wording and HTML (December 2026). A stream not listed has no tooltip. */
export const NOTES: Readonly<Record<string, string>> = {
  "Sortibak": "Zet de Sortibak op de aangegeven datum voor 7.00 uur aan de weg.",
  "Biobak": "Zet je Biobak op de aangegeven datum voor 7.00 uur aan de weg. Het legen van de Biobak is gratis.",
  "Biobak extra route": "Zet de Biobak op de aangegeven datum voor 7.00 uur aan de weg.",
  "Oud papier en karton": "Zet de Papierbak op de aangegeven datum voor 7.00 uur aan de weg.",
  "Restafvalcontainers": "Zet de grijze container op de aangegeven datum voor 7.00 uur aan de weg. Voor de grijze container wordt een bedrag per aanbieding en een bedrag per kilo in rekening gebracht.",
  "Chemisch afval": "Lever chemisch afval op de aangegeven datum in bij de inzamelauto in de buurt. Tijdstip en halteplaats staan in de flyer.",
  "Grofvuil aanmelden": "Meld grofvuil minimaal 2 werkdagen voor de aangegeven datum aan. Maak een afspraak via de Afvalapp, www.omrin.nl of bel SYP.",
  "Textiel": "Lever herbruikbaar textiel in of meld het&#xD;&#xA;aan bij de Estafette."
}

/** Every `step` days from `start` through `until`. */
export const every = (start: string, step: number, until: string): ReadonlyArray<string> =>
  Arr.makeBy(
    Math.floor(PlainDate.daysBetween(PlainDate.PlainDate.make(start), PlainDate.PlainDate.make(until)) / step) + 1,
    (i) => PlainDate.addDays(PlainDate.PlainDate.make(start), i * step)
  )

/** A home's two years, as Omrin lists them in December 2026. */
export const defaultYears: FakeHome["years"] = {
  "2026": {
    "Sortibak": every("2026-01-05", 14, "2026-12-31"),
    "Biobak": every("2026-01-12", 14, "2026-12-31"),
    "Oud papier en karton": every("2026-01-20", 28, "2026-12-31"),
    "Chemisch afval": ["2026-04-22", "2026-09-02"],
    "Grofvuil aanmelden": ["2026-02-17", "2026-06-09"],
    "Textiel": []
  },
  "2027": {
    "Sortibak": every("2027-01-04", 14, "2027-12-31"),
    "Biobak": every("2027-01-11", 14, "2027-12-31"),
    "Oud papier en karton": every("2027-01-19", 28, "2027-12-31"),
    "Chemisch afval": ["2027-04-21"],
    "Grofvuil aanmelden": ["2027-02-16"],
    "Textiel": []
  }
}

const home = (houseNumber: number, extra: Partial<FakeHome> = {}): FakeHome => ({
  postCode: "0000ZZ",
  houseNumber,
  street: "Teststraat",
  city: "TESTDORP",
  years: defaultYears,
  ...extra
})

/** The coming year listed, but not dated yet for this home. */
const undated2027: FakeHome["years"] = {
  "2026": { "Sortibak": every("2026-01-05", 14, "2026-12-31") },
  "2027": { "Sortibak": [], "Biobak": [] }
}

/**
 * The default: a home (1), two units of one number (2 A and 2 A-1), a home
 * with a unit addition only (3-2), a home whose coming year is not dated yet
 * (4), a flat with shared containers only (5), and a home whose notes test
 * the rules (6): a grey container at the door, two GFT rounds with their own
 * put-out sentences, and a dated stream whose note sends residents to a
 * shared container, a home whose years list streams but no day yet (8),
 * and an address the lookup knows but Omrin's calendar does not (9).
 */
export const defaultHomes: ReadonlyArray<FakeHome> = [
  home(1, { moved: ["2027-01-04"] }),
  home(2, { houseLetter: "A" }),
  home(2, { houseLetter: "A", addition: "1" }),
  home(3, { addition: "2" }),
  home(4, { years: undated2027 }),
  home(5, {
    years: {
      "2026": { "Restafval": [], "GFT afval": [], "Chemisch afval": ["2026-04-22"] },
      "2027": { "Restafval": [], "GFT afval": [], "Chemisch afval": ["2027-04-21"] }
    },
    notes: {
      "Restafval": "Restafval kan in de dichtstbijzijnde verzamelvoorziening.",
      "GFT afval": "Gft-afval &#x2B; etensresten kunnen in de dichtstbijzijnde verzamelcontainer.",
      "Chemisch afval": "Meld chemisch afval minimaal 2 werkdagen voor de aangegeven datum aan."
    }
  }),
  home(6, {
    years: {
      "2026": {
        "Restafvalcontainers": every("2026-01-07", 14, "2026-12-31"),
        "Biobak": every("2026-01-14", 14, "2026-12-31"),
        "Biobak extra route": ["2026-07-08", "2026-08-05"],
        "Oud papier en karton": every("2026-01-21", 28, "2026-12-31")
      },
      "2027": {
        "Restafvalcontainers": every("2027-01-06", 14, "2027-12-31"),
        "Biobak": every("2027-01-13", 14, "2027-12-31"),
        "Biobak extra route": ["2027-07-07", "2027-08-04"],
        "Oud papier en karton": every("2027-01-20", 28, "2027-12-31")
      }
    },
    notes: { "Oud papier en karton": "Papier en karton kan in de dichtstbijzijnde verzamelvoorziening." }
  }),
  home(8, { years: { "2026": { "Sortibak": [], "Biobak": [] }, "2027": { "Sortibak": [], "Biobak": [] } } }),
  home(9, { calendarUnknown: true })
]

/** The letter and addition as Omrin writes them: `A`, `2`, or `A   1`. */
export const omrinSuffix = (h: Pick<FakeHome, "houseLetter" | "addition">): string =>
  h.houseLetter !== undefined && h.addition !== undefined
    ? `${h.houseLetter}${h.addition.padStart(4, " ")}`
    : `${h.houseLetter ?? ""}${h.addition ?? ""}`

const compactSuffix = (text: string) => text.replace(/[^A-Za-z0-9]/g, "").toUpperCase()

const TOKEN = "fake-verification-token-0123456789"
const UFPRT = "fake-ufprt-token-0123456789abcdef"
const ANTIFORGERY = "fake-antiforgery"

const respondWith = (
  request: HttpClientRequest.HttpClientRequest,
  status: number,
  body: string | null,
  headers: Record<string, string>
) => HttpClientResponse.fromWeb(request, new Response(body, { status, headers }))

const html = (request: HttpClientRequest.HttpClientRequest, status: number, body: string, headers: Record<string, string> = {}) =>
  respondWith(request, status, body, { "content-type": "text/html; charset=utf-8", ...headers })

const cookie = (request: HttpClientRequest.HttpClientRequest, name: string): string =>
  new RegExp(`(?:^|;\\s*)${name.replace(/\./g, "\\.")}=([^;]*)`).exec(request.headers["cookie"] ?? "")?.[1] ?? ""

const requestText = (request: HttpClientRequest.HttpClientRequest): string =>
  Match.value(request.body).pipe(
    Match.tag("Uint8Array", (body) => new TextDecoder().decode(body.body)),
    Match.orElse(() => "")
  )

const lookup = (homes: ReadonlyArray<FakeHome>, request: HttpClientRequest.HttpClientRequest, url: URL) => {
  const [postCode = "", houseNumber = "", suffix = ""] = Arr.map(
    Arr.drop(url.pathname.split("/"), 3),
    (part) => decodeURIComponent(part)
  )
  const found = Arr.findFirst(homes, (h) =>
    h.postCode === postCode.replace(/\s+/g, "").toUpperCase() && String(h.houseNumber) === houseNumber &&
    compactSuffix(omrinSuffix(h)) === compactSuffix(suffix))
  return Option.match(found, {
    onNone: () => respondWith(request, 204, null, {}),
    onSome: (h) =>
      respondWith(
        request,
        200,
        JSON.stringify({
          id: 1,
          street: h.street,
          houseNr: h.houseNumber,
          houseNrAddition: h.blankSuffix ?? omrinSuffix(h),
          zipcode: h.postCode,
          city: h.city
        }),
        { "content-type": "application/json; charset=utf-8" }
      )
  })
}

const form = (request: HttpClientRequest.HttpClientRequest) =>
  html(
    request,
    200,
    `<html><body><form action="${CALENDAR_PATH}" method="post"><input type="text" id="ZipCode" name="ZipCode" value="">` +
      `<input name="__RequestVerificationToken" type="hidden" value="${TOKEN}" />` +
      `<input name="ufprt" type="hidden" value="${UFPRT}" /></form></body></html>`,
    { "set-cookie": `.AspNetCore.Antiforgery.fake=${ANTIFORGERY}; path=/; samesite=strict; httponly` }
  )

/** What a session cookie holds: the address sent, as the form had it. */
const Sent = Schema.Struct({ zipCode: Schema.String, houseNumber: Schema.String, addition: Schema.String })
type Sent = typeof Sent.Type
const SentJson = Schema.fromJsonString(Sent)

const submit = (request: HttpClientRequest.HttpClientRequest) => {
  const params = new URLSearchParams(requestText(request))
  const valid = cookie(request, ".AspNetCore.Antiforgery.fake") === ANTIFORGERY &&
    params.get("__RequestVerificationToken") === TOKEN && params.get("ufprt") === UFPRT
  if (!valid) return form(request)
  const sent: Sent = {
    zipCode: params.get("ZipCode") ?? "",
    houseNumber: params.get("HouseNr") ?? "",
    addition: params.get("HouseNrAddition") ?? ""
  }
  return respondWith(request, 302, null, {
    location: `${CALENDAR_PATH}?step=1`,
    "set-cookie": `UMB_SESSION=${encodeURIComponent(Schema.encodeSync(SentJson)(sent))}; path=/; httponly`
  })
}

const MOBILE = [["Jan", "Feb", "Mrt", "Apr", "Mei", "Jun"], ["Jul", "Aug", "Sep", "Okt", "Nov", "Dec"]]

/** Six months of days as Omrin's mobile table: one column per month, rows of days. */
const mobileTable = (year: string, months: ReadonlyArray<string>, offset: number, days: ReadonlyArray<string>, moved: ReadonlyArray<string>) => {
  const columns = Arr.map(months, (_, i) => Arr.filter(days, (d) => Number(d.slice(5, 7)) === offset + i + 1 && d.startsWith(year)))
  const rows = Math.max(0, ...Arr.map(columns, (c) => c.length))
  const cell = (d: string | undefined) =>
    d === undefined ? "<td>\n</td>" : `<td>\n ${Number(d.slice(8))}${Arr.contains(moved, d) ? `<span class="text--small">*</span>` : ""}\n</td>`
  return `<table class="table table--calendar-mobile">\n<thead>\n<tr>\n${
    Arr.map(months, (m) => `<th scope="col">\n ${m}\n</th>`).join("\n")
  }\n</tr>\n</thead>\n<tbody>\n${
    Arr.makeBy(rows, (r) => `<tr>\n${Arr.map(columns, (c) => cell(c[r])).join("\n")}\n</tr>`).join("\n")
  }\n</tbody>\n</table>`
}

const desktopTable = (days: ReadonlyArray<string>) =>
  `<table class="table table--calendar-desktop">\n<thead>\n<tr>\n<th scope="col">\n<span>Januari</span>\n</th>\n</tr>\n</thead>\n<tbody>\n${
    Arr.map(days, (d) => `<tr><td><span>${Number(d.slice(8))}</span></td></tr>`).join("\n")
  }\n</tbody>\n</table>`

const block = (year: string, name: string, days: ReadonlyArray<string>, moved: ReadonlyArray<string>, note: string) =>
  `<div class="toggle__item" data-toggle-item>\n<h3 class="toggle__title" data-toggle-title>\n ${name}\n` +
  (note === "" ? "" : `<div class="icon icon--information tooltip"><div class='tooltip-container' role='tooltip'>${note}<div data-popper-arrow></div></div></div>`) +
  `\n</h3>\n` +
  `<div class="toggle__content" data-toggle-content>\n${mobileTable(year, MOBILE[0] ?? [], 0, days, moved)}\n${
    mobileTable(year, MOBILE[1] ?? [], 6, days, moved)
  }\n${desktopTable(days)}\n</div>\n</div>`

/** The result page for what a session holds: years for a home Omrin knows, none otherwise. */
export const resultPage = (homes: ReadonlyArray<FakeHome>, form: Option.Option<Sent>): string => {
  // Omrin takes a suffix of blanks as none, and echoes none.
  const sent = Option.map(form, (s) => s.addition.trim() === "" ? { ...s, addition: "" } : s)
  const home = Option.flatMap(sent, (s) =>
    Arr.findFirst(homes, (h) =>
      `${h.postCode.slice(0, 4)} ${h.postCode.slice(4)}` === `${s.zipCode.slice(0, 4)} ${s.zipCode.slice(4).trim()}` &&
      String(h.houseNumber) === s.houseNumber && omrinSuffix(h) === s.addition && h.calendarUnknown !== true))
  const tabs = Option.match(home, {
    onNone: () => "",
    onSome: (h) =>
      Arr.map(Record.toEntries(h.years), ([year, streams], i) =>
        `<input type="radio" name="tabs" id="tab${i}" ${i === 0 ? "checked " : ""}/>\n<label for="tab${i}">${year}</label>\n` +
        `<div class="tab"><div class="tab__header"><h2>Afvalkalender ${year}</h2></div><div class="tab__content"><div class="toggle" data-toggle-group>\n${
          Arr.map(Record.toEntries(streams), ([name, days]) => block(year, name, days, h.moved ?? [], h.notes?.[name] ?? NOTES[name] ?? "")).join("\n")
        }\n</div>\n<p><span class="text--small">*Let op gewijzigde inzameldag</span></p></div></div>`).join("\n")
  })
  const links = Option.match(sent, {
    onNone: () => "",
    onSome: (s) => {
      const zip = encodeURIComponent(`${s.zipCode.slice(0, 4)} ${s.zipCode.slice(4).trim()}`)
      const addition = s.addition === "" ? "" : `&amp;addition=${encodeURIComponent(s.addition)}`
      return Arr.map(["2026", "2027"], (year) =>
        `<a id="trash-calender-download" href="/api/CalendarPdf?zipCode=${zip}&amp;houseNumber=${s.houseNumber}${addition}&amp;year=${year}" target="_blank"><span>Afvalkalender ${year}</span></a>`)
        .join("\n")
    }
  })
  return `<html><body><div class="maincontent"><div class="tabs-block">\n<div class="tabs">\n${tabs}\n</div>\n</div>\n` +
    `<h3>Downloads</h3>\n<div class="buttongroup">${links}</div></div></body></html>`
}

const result = (homes: ReadonlyArray<FakeHome>, request: HttpClientRequest.HttpClientRequest) => {
  const raw = cookie(request, "UMB_SESSION")
  const sent = raw === "" ? Option.none<Sent>() : Schema.decodeUnknownOption(SentJson)(decodeURIComponent(raw))
  return html(request, 200, resultPage(homes, sent))
}

/** Answers like the live site; anything else is a 404 page. */
export const respond = (homes: ReadonlyArray<FakeHome>) => (request: HttpClientRequest.HttpClientRequest, url: URL) =>
  Effect.succeed(
    url.origin !== HOST
      ? html(request, 404, "not here")
      : request.method === "GET" && url.pathname.startsWith("/api/postcodeapi/")
      ? lookup(homes, request, url)
      : url.pathname === CALENDAR_PATH && request.method === "POST"
      ? submit(request)
      : url.pathname === CALENDAR_PATH && url.searchParams.get("step") === "1"
      ? result(homes, request)
      : url.pathname === CALENDAR_PATH
      ? form(request)
      : html(request, 404, "not found")
  )

/** An `HttpClient` serving the given homes (the default when none are given). */
export const fakeHttpClient = (homes: ReadonlyArray<FakeHome> = defaultHomes): HttpClient.HttpClient =>
  HttpClient.make((request, url) => respond(homes)(request, url))

export type FakeOmrin = ReadonlyArray<FakeHome>
