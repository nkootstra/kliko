/**
 * An in-memory Montferland afvalwijzer for tests: the real SDK runs against
 * it, so tests see what the live site does (the redirect that only sets the
 * session cookie, the form's state, the sign-in's redirect or refusal, the
 * calendar page's address block and year tabs, the year postback's redirect,
 * and the printable calendar as a one-page PDF with a compressed font map)
 * without the network.
 *
 * It keeps no state: the session cookie holds the address and the selected
 * year, so two sessions never meet, as on the live site.
 *
 * The default holds a few homes at the postcode `0000ZZ`, which no real
 * address has, in "Teststraat, Testdorp". Any other address is refused.
 */
import { PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import { HOST } from "./Config.ts"
import { FIELDS, REFUSAL } from "./schemas/Page.ts"
import { MONTHS, WEEKDAYS } from "./schemas/Pdf.ts"

/** A day on the printable calendar: the date and the stream's name as printed. */
export interface FakeDay {
  readonly date: string
  readonly name: string
}

export interface FakeHome {
  readonly postCode: string
  readonly houseNumber: number
  readonly houseLetter?: string
  readonly addition?: string
  readonly street: string
  readonly town: string
  /** Every printed day, across years. Empty: a known address the calendar lists nothing for. */
  readonly days: ReadonlyArray<FakeDay>
  /** The suffix the site names this home with, when it names another unit than the one signed in (`""`: the bare number). */
  readonly namedSuffix?: { readonly houseLetter: string; readonly addition: string }
}

export interface FakeMontferland {
  readonly homes: ReadonlyArray<FakeHome>
  /** The year tabs, in order, as the calendar page offers them. */
  readonly years: ReadonlyArray<number>
  /** The year a new session shows. */
  readonly current: number
}

/** Every `step` days from `start` through `until`, under one name. */
export const every = (name: string, start: string, step: number, until: string): ReadonlyArray<FakeDay> =>
  Arr.makeBy(
    Math.floor(PlainDate.daysBetween(PlainDate.PlainDate.make(start), PlainDate.PlainDate.make(until)) / step) + 1,
    (i) => ({ date: PlainDate.addDays(PlainDate.PlainDate.make(start), i * step), name })
  )

/** A calendar from January 2026 through December 2027, as the afvalwijzer prints Montferland's. */
export const defaultDays: ReadonlyArray<FakeDay> = [
  ...every("Restafval", "2026-01-06", 28, "2027-12-31"),
  ...every("GFT afval", "2026-01-12", 14, "2027-12-31"),
  ...every("PMD", "2026-01-14", 14, "2027-12-31"),
  ...every("Papier", "2026-01-17", 28, "2027-12-31")
]

const home = (houseNumber: number, extra: Partial<FakeHome> = {}): FakeHome => ({
  postCode: "0000ZZ",
  houseNumber,
  street: "Teststraat",
  town: "Testdorp",
  days: defaultDays,
  ...extra
})

/**
 * The default: a home (1), a letter unit (2 A), an addition (3, addition 2),
 * a known address the calendar lists no day for (4), a home with a stream no
 * rule covers (5), and a letter unit the site names as its bare number (6 B).
 */
export const defaultHomes: ReadonlyArray<FakeHome> = [
  home(1),
  home(2, { houseLetter: "A" }),
  home(3, { addition: "2" }),
  home(4, { days: [] }),
  home(5, { days: [...defaultDays, { date: "2027-01-09", name: "Kerstbomen" }] }),
  home(6, { houseLetter: "B", namedSuffix: { houseLetter: "", addition: "" } })
]

export const defaultMontferland: FakeMontferland = { homes: defaultHomes, years: [2025, 2026, 2027], current: 2026 }

/** The postback target of a year tab: the live site's ids run three behind the labels (`bt2024` is 2027). */
export const targetOf = (year: number): string => `ctl00$content$bt${year - 3}`

const suffixOf = (h: { readonly houseLetter?: string | undefined; readonly addition?: string | undefined }): string =>
  `${h.houseLetter ?? ""}${h.addition ?? ""}`.toUpperCase()

const keyOf = (h: FakeHome): string => `${h.postCode}:${h.houseNumber}:${suffixOf(h)}`

const named = (h: FakeHome) => h.namedSuffix ?? { houseLetter: h.houseLetter ?? "", addition: h.addition ?? "" }

/** How the calendar page writes the address's first line: `Teststraat 12 A 3`. */
export const pageLine = (h: FakeHome): string =>
  [h.street, String(h.houseNumber), named(h).houseLetter, named(h).addition].filter((part) => part !== "").join(" ")

/** How the printable calendar writes it: `Teststraat 12A 3`. */
export const printLine = (h: FakeHome): string =>
  [h.street, `${h.houseNumber}${named(h).houseLetter}`, named(h).addition].filter((part) => part !== "").join(" ")

/** The second line, on both: `0000 ZZ Testdorp`. */
export const placeLine = (h: FakeHome): string => `${h.postCode.slice(0, 4)} ${h.postCode.slice(4)} ${h.town}`

const STATE = `<input type="hidden" name="__VIEWSTATE" id="__VIEWSTATE" value="fakeviewstate&#39;0" />` +
  `<input type="hidden" name="__VIEWSTATEGENERATOR" id="__VIEWSTATEGENERATOR" value="0000AAAA" />` +
  `<input type="hidden" name="__EVENTVALIDATION" id="__EVENTVALIDATION" value="fakevalidation" />`

const formPage = (refused: boolean): string =>
  `<!DOCTYPE html><html><body><form method="post" action="./aanmelden.aspx" id="form1">${STATE}` +
  `<input name="${FIELDS.postCode}" type="text" /><input name="${FIELDS.houseNumber}" type="text" /><input name="${FIELDS.suffix}" type="text" />` +
  (refused ? `<span id="ctl00_content_lblMelding" class="lbl">&nbsp;&nbsp;${REFUSAL}</span>` : "") +
  `<input type="submit" name="${FIELDS.submit}" value="Verder" /></form>` +
  `<p>Heeft u vragen, een melding of kloppen de gegevens op deze afvalwijzer niet met de werkelijkheid?</p></body></html>`

const escapeHtml = (text: string): string => text.replace(/&/g, "&amp;").replace(/'/g, "&#39;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

/** The calendar page, as the live site writes it (much shortened). */
export const calendarPage = (h: FakeHome, fake: FakeMontferland, year: number): string =>
  `<!DOCTYPE html><html><body><form method="post" action="./kalender.aspx" id="form1">${STATE}` +
  `<div class="Block"><h2>Uw adres:</h2> <span class="HoriBorder"></span> <a id="ctl00_lnkWijzigen" class="lbl" ` +
  `href="javascript:__doPostBack(&#39;ctl00$lnkWijzigen&#39;,&#39;&#39;)"><p>${escapeHtml(pageLine(h))} </br>${escapeHtml(placeLine(h))}</p></a> </span></div>` +
  `<div id="jaren">${
    fake.years.map((y) => `<a class="${y === year ? "Active" : ""}" href="javascript:__doPostBack(&#39;${targetOf(y)}&#39;,&#39;&#39;)">${y}</a>`)
      .join("")
  }</div>` +
  `<h2>Inzamelschema december ${year}</h2></form></body></html>`

const encoder = new TextEncoder()

/** Two bytes per glyph: each character of the CID font gets its own glyph id. */
const glyphOf = (char: string): string => (0x0300 + char.charCodeAt(0)).toString(16).toUpperCase().padStart(4, "0")

const hex = (text: string): string => `<${Arr.map(Arr.fromIterable(text), glyphOf).join("")}>`

const adler32 = (bytes: Uint8Array): number => {
  const [a, b] = Arr.reduce(Arr.fromIterable(bytes), [1, 0], ([a, b], byte) => {
    const next = (a + byte) % 65521
    return [next, (b + next) % 65521]
  })
  return ((b << 16) | a) >>> 0
}

/** A zlib stream of stored (uncompressed) blocks: what `/FlateDecode` reads, without a compressor. */
export const stored = (data: Uint8Array): Uint8Array => {
  const parts = Arr.chunksOf(Arr.fromIterable(data), 65535)
  const blocks = Arr.flatMap(parts, (part, i) => {
    const length = part.length
    return [i === parts.length - 1 ? 1 : 0, length & 0xff, length >> 8, ~length & 0xff, (~length >> 8) & 0xff, ...part]
  })
  const check = adler32(data)
  return Uint8Array.from([0x78, 0x01, ...(parts.length === 0 ? [1, 0, 0, 0xff, 0xff] : blocks), check >>> 24, (check >> 16) & 0xff, (check >> 8) & 0xff, check & 0xff])
}

const COLUMNS = [67, 192, 317, 442]
const ROWS = [689, 499, 309]

const NOTES = [
  "*) In deze kalender is geen rekening gehouden met eventuele wijzigingen door weersomstandigheden, feestdagen, etc.",
  "Het printen van deze pdf is daarom op eigen verantwoordelijkheid. "
]

const text = (font: string, size: number, x: number, y: number, shown: string): string =>
  `/${font} ${size} Tf\nBT\n${x} ${y} Td\n${shown} Tj\nET \n`

/**
 * The printable calendar of one year, drawn as the live report draws it (fewer pictures). `fontMap` replaces the compressed glyph map's bytes (a stream that does
 * not inflate, or a decompression bomb), its `/Length` kept true.
 */
export const printable = (h: FakeHome, year: number, options: { readonly fontMap?: Uint8Array } = {}): Uint8Array => {
  const days = Arr.filter(h.days, (d) => d.date.startsWith(`${year}-`))
  const months = Arr.map(MONTHS, (month, i) => {
    const x = COLUMNS[i % 4] ?? 0
    const y = ROWS[Math.floor(i / 4)] ?? 0
    const inMonth = Arr.filter(days, (d) => Number(d.date.slice(5, 7)) === i + 1)
    return text("F0", 10, x, y, hex(month)) + Arr.map(inMonth, (d, k) => {
      const at = y - 16 - 15 * k
      const weekday = WEEKDAYS[PlainDate.isoWeekday(PlainDate.PlainDate.make(d.date)) - 1] ?? ""
      return text("F0", 9, x, at, hex(d.date.slice(8, 10))) + text("F1", 9, x + 12, at, `(${d.name})`) + text("F1", 9, x + 50, at, `(\\(${weekday}\\))`)
    }).join("")
  }).join("")
  const content = "0 0 0 rg\n" + text("F0", 30, 56, 792, hex(`Afvalwijzer ${year}`)) +
    text("F0", 14, 56, 774, hex(printLine(h))) + text("F0", 14, 56, 760, hex(placeLine(h))) +
    "q \n370 754.280 179.200 62.720 re W n\n179.200 0 0 62.720 370 754.280 cm \n/I0 Do\nQ \n" +
    "1 1 1 rg\n" + months + "0 0 0 rg\n" + Arr.map(NOTES, (note, i) => text("F0", 8, 140, 132 - 10 * i, hex(note))).join("")
  const chars = Arr.dedupe(Arr.fromIterable(
    `Afvalwijzer ${year}${printLine(h)}${placeLine(h)}${MONTHS.join("")}0123456789${NOTES.join("")}`
  ))
  const cmap = encoder.encode(
    "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n" +
      Arr.map(Arr.chunksOf(chars, 100), (chunk) =>
        `${chunk.length} beginbfchar\n${Arr.map(chunk, (c) => `<${glyphOf(c)}> <${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}>`).join("\n")}\nendbfchar\n`)
        .join("") +
      "endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend"
  )
  const packed = options.fontMap ?? stored(cmap)
  const picture = stored(Uint8Array.from([0, 0, 0]))
  const body = encoder.encode(content)
  const parts: ReadonlyArray<Uint8Array> = [
    encoder.encode("%PDF-1.3\r\n1 0 obj\r<< /Creator (GSD ICT-Services BV) >>\rendobj\r"),
    encoder.encode("2 0 obj\r<< /Type /Catalog /Pages 3 0 R >>\rendobj\r3 0 obj\r<< /Type /Pages /Kids [4 0 R] /Count 1 >>\rendobj\r"),
    encoder.encode("4 0 obj\r<< /Type /Page /Parent 3 0 R /Contents 5 0 R /Resources << /Font << /F0 8 0 R /F1 9 0 R >> /XObject << /I0 7 0 R >> >> >>\rendobj\r"),
    // As on the live afvalwijzer: objects with no stream (the fonts, with their /Subtype) come before the drawing.
    encoder.encode("8 0 obj\r<< /Type /Font /Subtype /Type0 /ToUnicode 6 0 R >>\rendobj\r9 0 obj\r<< /Type /Font /Subtype /TrueType >>\rendobj\r"),
    encoder.encode(`5 0 obj\r<< /Length ${body.length} >>\rstream\r\n`),
    body,
    encoder.encode(`\r\nendstream\rendobj\r6 0 obj\r<< /Length ${packed.length} /Filter /FlateDecode >>\rstream\r\n`),
    packed,
    encoder.encode(`\r\nendstream\rendobj\r7 0 obj\r<< /Type /XObject /Subtype /Image /Name /I0 /Length ${picture.length} /Width 1 /Height 1 /Filter /FlateDecode >>\rstream\r\n`),
    picture,
    encoder.encode("\r\nendstream\rendobj\rtrailer\r<< /Root 2 0 R >>\r%%EOF\r")
  ]
  const out = new Uint8Array(Arr.reduce(parts, 0, (size, part) => size + part.length))
  Arr.reduce(parts, 0, (offset, part) => {
    out.set(part, offset)
    return offset + part.length
  })
  return out
}

const COOKIE = "ASP.NET_SessionId"

const sessionOf = (request: HttpClientRequest.HttpClientRequest): Option.Option<string> =>
  Option.fromNullishOr(new RegExp(`(?:^|;\\s*)${COOKIE.replace(".", "\\.")}=([^;]*)`).exec(request.headers["cookie"] ?? "")).pipe(
    Option.flatMap(([, value]) => Option.fromNullishOr(value))
  )

/** The home and year a session cookie holds, if it holds an address. */
const sessionHome = (fake: FakeMontferland, request: HttpClientRequest.HttpClientRequest): Option.Option<{ readonly home: FakeHome; readonly year: number }> =>
  Option.flatMap(sessionOf(request), (value) => {
    const [key, year] = decodeURIComponent(value).split("|")
    return Option.map(Arr.findFirst(fake.homes, (h) => keyOf(h) === key), (h) => ({ home: h, year: Number(year) }))
  })

const answer = (request: HttpClientRequest.HttpClientRequest, status: number, body: BodyInit | null, headers: Record<string, string>) =>
  HttpClientResponse.fromWeb(request, new Response(body, { status, headers }))

const html = (request: HttpClientRequest.HttpClientRequest, body: string, cookie?: string) =>
  answer(request, 200, body, {
    "content-type": "text/html; charset=utf-8",
    ...(cookie === undefined ? {} : { "set-cookie": `${COOKIE}=${cookie}; path=/; HttpOnly; SameSite=Lax` })
  })

const redirect = (request: HttpClientRequest.HttpClientRequest, location: string, cookie?: string) =>
  answer(request, 302, `<html><body><h2>Object moved to <a href="${location}">here</a>.</h2></body></html>`, {
    location,
    "content-type": "text/html; charset=utf-8",
    ...(cookie === undefined ? {} : { "set-cookie": `${COOKIE}=${cookie}; path=/; HttpOnly; SameSite=Lax` })
  })

const formOf = (request: HttpClientRequest.HttpClientRequest): URLSearchParams =>
  new URLSearchParams(Match.value(request.body).pipe(
    Match.tag("Uint8Array", (body) => new TextDecoder().decode(body.body)),
    Match.orElse(() => "")
  ))

const cookieFor = (h: FakeHome, year: number): string => encodeURIComponent(`${keyOf(h)}|${year}`)

const hasState = (form: URLSearchParams): boolean =>
  form.get("__VIEWSTATE") === "fakeviewstate'0" && form.get("__VIEWSTATEGENERATOR") === "0000AAAA" && form.get("__EVENTVALIDATION") === "fakevalidation"

/** The fake afvalwijzer, one request at a time. */
const site = (fake: FakeMontferland) => (request: HttpClientRequest.HttpClientRequest, url: URL): HttpClientResponse.HttpClientResponse => {
  const at = sessionHome(fake, request)
  const fresh = Option.isNone(sessionOf(request))
  const path = url.pathname
  if (url.origin !== HOST) return answer(request, 404, null, {})
  if (path === "/aanmelden.aspx" && request.method === "GET") {
    return fresh ? redirect(request, "/aanmelden.aspx", "fresh") : html(request, formPage(false))
  }
  if (path === "/aanmelden.aspx" && request.method === "POST") {
    const form = formOf(request)
    if (fresh || !hasState(form) || form.get(FIELDS.submit) !== "Verder") return answer(request, 500, "Server Error", { "content-type": "text/html" })
    const postCode = (form.get(FIELDS.postCode) ?? "").replace(/\s/g, "").toUpperCase()
    const houseNumber = Number(form.get(FIELDS.houseNumber) ?? "")
    const suffix = (form.get(FIELDS.suffix) ?? "").replace(/\s/g, "").toUpperCase()
    return Option.match(Arr.findFirst(fake.homes, (h) => h.postCode === postCode && h.houseNumber === houseNumber && suffixOf(h) === suffix), {
      onNone: () => html(request, formPage(true)),
      onSome: (h) => redirect(request, "/introductie.aspx", cookieFor(h, fake.current))
    })
  }
  if (path === "/kalender.aspx" && request.method === "GET") {
    return Option.match(at, {
      onNone: () => redirect(request, "/aanmelden.aspx"),
      onSome: ({ home: h, year }) => html(request, calendarPage(h, fake, year))
    })
  }
  if (path === "/kalender.aspx" && request.method === "POST") {
    const form = formOf(request)
    const year = Arr.findFirst(fake.years, (y) => targetOf(y) === form.get("__EVENTTARGET"))
    return Option.match(Option.all({ at, year }), {
      onNone: () => answer(request, 500, "Server Error", { "content-type": "text/html" }),
      onSome: ({ at, year }) => hasState(form) ? redirect(request, "/kalender.aspx", cookieFor(at.home, year)) : answer(request, 500, "Server Error", {})
    })
  }
  if (path === "/rpt_afvalkalender.aspx" && request.method === "GET") {
    return Option.match(at, {
      onNone: () => redirect(request, "/aanmelden.aspx"),
      onSome: ({ home: h, year }) => answer(request, 200, new Blob([printable(h, year).slice()]), { "content-type": "application/pdf" })
    })
  }
  return answer(request, 404, "Not Found", { "content-type": "text/html" })
}

/** Answers like the live afvalwijzer; another host or path is a 404. */
export const respond = (fake: FakeMontferland) => (request: HttpClientRequest.HttpClientRequest, url: URL): Effect.Effect<HttpClientResponse.HttpClientResponse> =>
  Effect.succeed(site(fake)(request, url))

/** An `HttpClient` that is the fake afvalwijzer. */
export const fakeHttpClient = (fake: FakeMontferland = defaultMontferland): HttpClient.HttpClient =>
  HttpClient.make(respond(fake))
