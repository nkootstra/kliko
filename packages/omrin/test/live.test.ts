/**
 * Contract test against Omrin's site: the proof behind the registry, and the
 * canary for upstream drift. Skipped unless `KLIKO_LIVE=1`.
 *
 * For every municipality in the registry (served, and those listed as not yet
 * proven when `KLIKO_LIVE_CANDIDATES=1`) it picks random addresses from PDOK at
 * run time and asks the full stack (PDOK locator, the Omrin collector) about
 * them. Every sampled home's calendar is compared with the calendar PDF Omrin's
 * own site offers for it (`/api/CalendarPdf?zipCode=&houseNumber=&addition=&year=`,
 * the "Afvalkalender 2027" download on the result page). The PDF is asked for
 * directly, without the form or a session, and read with this file's own PDF
 * text reader and stream table, sharing no code with the SDK. An address Kliko
 * cannot find is checked against the PDF too: Omrin must refuse it there
 * (`400`).
 *
 * Addresses, cookies, PDFs and responses are never written down or logged:
 * only counts are, and the names of streams no rule covers. The PDF prints the
 * address: nothing from it but day numbers, column positions and stream names
 * is ever read.
 *
 * Omrin publishes no rate limit. A home costs about nine requests, thirteen at
 * most: four from Kliko (finding it: the lookup and the form's three steps; its
 * calendar reads the page the find has just read, or, more than 30 seconds
 * later, the same four again), two PDFs a second apart, and
 * the oracle's own form session for the notes (three); then the test waits
 * eight seconds before the next home, about one request a second on average.
 * An address the lookup does not know costs one request from Kliko.
 *
 *   KLIKO_LIVE=1 bun run test
 *   KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=30 KLIKO_LIVE_CANDIDATES=1 bun run test   # survey the candidates too
 *   KLIKO_LIVE=1 KLIKO_LIVE_REPORT=/tmp/omrin.jsonl ...                       # counts per municipality, one JSON line each
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Calendar, PickupType, PlainDate, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import { Pdok } from "@kliko/pdok"
import { LiveOutcome, LiveRefusal, LiveSample } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Cause from "effect/Cause"
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import { FetchHttpClient } from "effect/http"
import * as Cookies from "effect/http/Cookies"
import * as HttpBody from "effect/http/HttpBody"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as UrlParams from "effect/http/UrlParams"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import * as TestClock from "effect/testing/TestClock"
import { constants, deflateSync, inflateRawSync } from "node:zlib"
import { Omrin, Registry, Testing, toCollector } from "../src/index.ts"
import { drawHomes } from "./draws.ts"

const http = FetchHttpClient.layer
const sdk = Omrin.layer.pipe(Layer.provide(http))

const CANDIDATES = process.env["KLIKO_LIVE_CANDIDATES"] === "1"

/** The registry, with the candidates served too when surveying them. */
const entry: Registry.Registry = CANDIDATES
  ? { ...Registry.registry, served: [...Registry.registry.served, ...Arr.map(Registry.registry.excluded, (e) => e.municipality)], excluded: [] }
  : Registry.registry

/** The full stack: PDOK routes, the Omrin collector answers. */
const stack = Calendar.layer(Effect.map(Effect.service(Omrin), (api) => Arr.of(toCollector(entry, api)))).pipe(
  Layer.provide(ResponseCache.layerNone),
  Layer.provide(Pdok.layer().pipe(Layer.provide(http))),
  Layer.provideMerge(sdk),
  Layer.provideMerge(http)
)

/** What happened to one address, as a tag: errors are reduced to their tag, so a failure never prints the address. */
type Outcome =
  | "nextYear" // resolved at Omrin; regular pickups after January next year
  | "thisYearOnly" // resolved; pickups, but none next calendar year
  | "noSchedule" // resolved; no bin at the door
  | "paperLeftOut" // Ermelo: paper this year only, left out of Omrin's 2027 calendar, and Kliko says so (the owner's decision)
  | "elsewhere" // resolved at another collector
  | "missedPlain" // not found, no letter or addition; Omrin's PDF refuses it too
  | "missedSuffix" // not found, with a letter or addition; Omrin's PDF refuses it too
  | "pdfFindsKlikoMisses" // not found by Kliko, but Omrin's PDF has a calendar for it
  | "pdfRefusesFound" // found by Kliko, no letter or addition, but Omrin's PDF refuses the address
  | "oracleUnavailable" // a unit found by Kliko whose PDF Omrin refuses (its own download link is broken): never a pass
  | `failed:${string}` // anything else, by error tag, twice in a row

/** Stream names no rule maps, seen and accepted as "check with your collector" (see `schemas/PickupType.ts`). */
const KNOWN_UNMAPPED: ReadonlyArray<string> = [
  "Grofvuil",
  "Grofvuil aanmelden",
  "Grofvuil en elektrische apparaten",
  "Elektrische apparaten",
  "Snoeiafval",
  "Grof tuinafval en takken",
  "Klein tuinafval",
  "Klein tuinafval zomer",
  "Takken en snoeiafval",
  "Textiel",
  "BEST-tas",
  // A GFT bin emptied only when the resident asks (Opsterland): never the GFT round, so never "put it out".
  "Biobak op afroep",
  // Chemical waste that is booked at home or brought to a recycling centre: no truck in its note.
  "Chemisch afval",
  "Klein chemisch afval"
]

/**
 * The PDF's stream names as Kliko names them, for streams whose name settles
 * it: the oracle's own table, not the SDK's. Chemical waste and streams at a
 * shared container are decided from the stream's note instead ({@link oracleKey}).
 */
const ORACLE_KEYS: Record<string, string> = {
  "Sortibak": "GREY_PACKAGES",
  "Restafval": "GREY",
  "Restafvalcontainers": "GREY",
  "Biobak": "GREEN",
  "Biobak extra route": "GREEN",
  "GFT afval": "GREEN",
  "GFT-afval": "GREEN",
  "GFT Afval": "GREEN",
  "GFTe afval": "GREEN",
  "Oud papier en karton": "PAPER",
  "Kerstbomen": "TREE"
}

/** The oracle's own reading of chemical-waste names. */
const ORACLE_CHEMICAL: ReadonlyArray<string> = ["Chemisch afval", "Klein chemisch afval"]

/**
 * How the oracle names a stream, given every note Omrin's page shows for it:
 * a stream at a shared container is only its name; chemical waste is a
 * drop-off only when each of its notes names the truck; a stream residents
 * bring somewhere ("Breng … naar …") is only its name, unless a note also puts
 * a bin out ("Zet … aan de weg."); any other stream by
 * {@link ORACLE_KEYS}, or its name.
 */
export const oracleKey = (title: string, notes: ReadonlyArray<string>): string =>
  notes.some((note) => note.toLowerCase().includes("verzamelvoorziening") || note.toLowerCase().includes("verzamelcontainer"))
    ? title
    : ORACLE_CHEMICAL.includes(title)
    ? notes.length > 0 && notes.every((note) => note.includes("inzamelauto")) ? "MOBILE_DROP_OFF" : title
    : notes.some((note) => oracleBrings(note) && !oraclePutsOut(note))
    ? title
    : ORACLE_KEYS[title] ?? title

/** The oracle's own reading of a drop-off note: one of its sentences starts with "Breng" and names a place with "naar". */
const oracleBrings = (note: string): boolean =>
  note.split(/(?<=[.!?])\s+/).some((sentence) => sentence.startsWith("Breng ") && sentence.split(/\s+/).includes("naar"))

/** The oracle's own reading of a put-out note: one of its sentences starts with "Zet " and ends at the kerb or the container place. */
const oraclePutsOut = (note: string): boolean =>
  note.split(/(?<=[.!?])\s+/).some((sentence) =>
    sentence.startsWith("Zet ") && (sentence.endsWith("aan de weg.") || sentence.endsWith("op de containeraanbiedplaats."))
  )

/**
 * The titles the oracle reads as a drop-off for one home, from the notes of
 * its page's dated blocks ({@link oracleNotesOf} with `datedOnly`): a "Breng …
 * naar" note and no put-out sentence, the oracle's own reading. Kliko leaves
 * such a stream to the collector under its name, whatever the name.
 */
export const oracleDropOffs = (dated: Record<string, ReadonlyArray<string>>): ReadonlyArray<string> =>
  Object.keys(dated).filter((title) => (dated[title] ?? []).some((note) => oracleBrings(note) && !oraclePutsOut(note)))

/**
 * The names Kliko left to the collector at one home that the unmapped check
 * must judge: every one, except a name the oracle read as a drop-off for that
 * same home. Never a list of names exempt everywhere.
 */
export const unmappedToJudge = (unknown: ReadonlyArray<string>, dropOffs: ReadonlyArray<string>): ReadonlyArray<string> =>
  unknown.filter((name) => !dropOffs.includes(name))

/** HTML text as read: numeric and the common named entities, tags dropped, spaces collapsed. */
const oracleText = (html: string): string =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#([0-9]+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&quot;/g, "\"").replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&")
    .split(/\s+/).filter((word) => word !== "").join(" ")

/** A day in a stream's own tables, as the oracle reads one: a cell that starts with a number. */
const ORACLE_DAY_CELL = /<td>\s*(?:<span>\s*)?\d/

/**
 * Every note per stream title on Omrin's result page, read without the SDK:
 * the text after each `data-toggle-title>` up to the next tag is the title, and
 * the first tooltip before the next title is its note. With `datedOnly`, only
 * the notes of stream blocks that list a day: a page can list one title twice
 * in a year (Elburg: "Oud papier en karton" dated with its own note, and again
 * with no day and a note sending residents to a shared container), and the
 * undated block's note says nothing about the dated days. A title whose
 * blocks list no day is then absent.
 */
export const oracleNotesOf = (html: string, datedOnly = false): Record<string, ReadonlyArray<string>> => {
  const notes: Record<string, Array<string>> = {}
  const parts = html.split("data-toggle-title>").slice(1)
  parts.forEach((part) => {
    if (datedOnly && !ORACLE_DAY_CELL.test(part)) return
    const title = oracleText(part.slice(0, part.indexOf("<")))
    const start = part.indexOf("role='tooltip'>")
    const end = part.indexOf("<div data-popper-arrow", start)
    const note = start < 0 || end < 0 ? "" : oracleText(part.slice(start + "role='tooltip'>".length, end))
    notes[title] = [...(notes[title] ?? []), ...(note === "" || (notes[title] ?? []).includes(note) ? [] : [note])]
  })
  return notes
}

/**
 * Ermelo's homes without paper in Omrin's 2027 calendar: the oracle's own copy of the case the owner accepted on
 * 23 December 2026. Nothing else may lack next year's days, in Ermelo or elsewhere.
 */
const PAPER_LEFT_OUT = { code: "0233", title: "Oud papier en karton", year: 2027 }

/**
 * Whether Omrin's calendar for that year leaves paper out: its PDF has days but none for paper, and the page's tab
 * for the year does not send paper to a shared container.
 */
export const leavesPaperOut = (days: ReadonlyArray<string>, html: string): boolean => {
  const tab = html.split(/<label for="tab\d+">/).find((part) => part.startsWith(String(PAPER_LEFT_OUT.year))) ?? ""
  const notes = oracleNotesOf(tab)[PAPER_LEFT_OUT.title] ?? []
  const listed = days.filter((day) => day.startsWith(`${PAPER_LEFT_OUT.year}-`))
  return listed.length > 0 && !listed.some((day) => day.slice(11) === PAPER_LEFT_OUT.title) &&
    !notes.some((note) => /verzamel(voorziening|container)/i.test(note))
}

const PDF = "https://www.omrin.nl/api/CalendarPdf"
const USER_AGENT = "kliko-omrin-live-test (+https://github.com/nkootstra/kliko)"

/** The PDF's month columns: January's left edge, and the step to the next month (December 2026). */
const FIRST_COLUMN = 240.3
const COLUMN_STEP = 29.692

/** The PDF answered in a way this test does not know: says what, never the content. */
class OracleError extends Schema.TaggedError<OracleError>()("OracleError", { what: Schema.String }) {}

/** One piece of text the PDF draws: where, in which font, and what. */
interface Drawn {
  readonly x: number
  readonly y: number
  readonly font: string
  readonly text: string
}

const latin1 = new TextDecoder("latin1")

/**
 * A Flate stream, inflated; none for a stream that is not one (an image, say).
 * Read past its two-byte zlib header as raw deflate with the full window: the
 * PDF's text stream declares a smaller window than it uses, which PDF readers
 * forgive and zlib does not. `Z_SYNC_FLUSH` keeps what inflated when bytes
 * follow the stream's end.
 */
const inflate = (bytes: Uint8Array): ReadonlyArray<string> =>
  bytes.length < 2 || ((bytes[0] ?? 0) & 0x0f) !== 8
    ? []
    : Result.match(Result.try(() => inflateRawSync(bytes.subarray(2), { finishFlush: constants.Z_SYNC_FLUSH }).toString("latin1")), {
      onSuccess: (text) => [text],
      onFailure: () => []
    })

/** A PDF string's text: `\(`, `\)`, `\\` and octal escapes (`\226`) read as the characters they stand for. */
const unescape = (raw: string): string =>
  raw.replace(/\\([0-7]{1,3}|[\s\S])/g, (_, escaped: string) =>
    /^[0-7]+$/.test(escaped)
      ? String.fromCharCode(parseInt(escaped, 8))
      : ({ n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" } as Record<string, string>)[escaped] ?? escaped)

/** Every piece of text the PDF draws, with its position: text blocks' `Tf`, `Td`, `Tm` and `Tj`. */
const drawn = (pdf: Uint8Array) =>
  Effect.gen(function*() {
    const raw = latin1.decode(pdf)
    const bodies = Array.from(raw.matchAll(/(?<!end)stream\r?\n/g), (m) => {
      const start = (m.index ?? 0) + m[0].length
      return pdf.subarray(start, raw.indexOf("endstream", start))
    })
    const texts = bodies.flatMap(inflate)
    const blocks = texts.filter((t) => t.includes("BT")).flatMap((text) =>
      Array.from(text.matchAll(/\bBT\b([\s\S]*?)\bET\b/g), (b) => b[1] ?? "")
    )
    const operator = /\/(\w+) ([\d.]+) Tf|([-\d.]+) ([-\d.]+) Td|(?:[-\d.]+ ){4}([-\d.]+) ([-\d.]+) Tm|\(((?:\\.|[^\\)])*)\) ?Tj/g
    return blocks.flatMap((block): ReadonlyArray<Drawn> => {
      const state = { x: 0, y: 0, font: "" }
      return Array.from(block.matchAll(operator)).flatMap((t): ReadonlyArray<Drawn> => {
        if (t[1] !== undefined) state.font = `${t[1]} ${t[2]}`
        else if (t[3] !== undefined) state.x += Number(t[3]), state.y += Number(t[4])
        else if (t[5] !== undefined) state.x = Number(t[5]), state.y = Number(t[6])
        else if (t[7] !== undefined) return [{ x: state.x, y: state.y, font: state.font, text: unescape(t[7]) }]
        return []
      })
    })
  })

/** Omrin's own form of a letter and addition, built here: `A`, `2`, or `A   1`. */
const omrinAddition = (input: LiveSample.Sampled["input"]) =>
  input.houseLetter !== "" && input.addition !== ""
    ? `${input.houseLetter.toUpperCase()}${input.addition.toUpperCase().padStart(4, " ")}`
    : `${input.houseLetter}${input.addition}`.toUpperCase()

/**
 * One year of the PDF as `date|stream`: a stream's name in the left margin
 * (`F2 9`), its days to the right in twelve month columns, each day on the
 * stream's own row (at or just below its name). None: Omrin refuses the address.
 */
const pdfYear = (input: LiveSample.Sampled["input"], year: number) =>
  Effect.gen(function*() {
    const client = (yield* HttpClient.HttpClient).pipe(
      HttpClient.mapRequest(HttpClientRequest.setHeader("User-Agent", USER_AGENT)),
      HttpClient.transformResponse(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }))
    )
    const postCode = input.postCode.replace(/\s/g, "").toUpperCase()
    const addition = omrinAddition(input)
    const response = yield* client.get(PDF, {
      urlParams: {
        zipCode: `${postCode.slice(0, 4)} ${postCode.slice(4)}`,
        houseNumber: String(input.houseNumber),
        ...(addition === "" ? {} : { addition }),
        year: String(year)
      }
    })
    if (response.status === 400) return { known: false, days: [] as ReadonlyArray<string> }
    if (response.status !== 200 || !(response.headers["content-type"] ?? "").startsWith("application/pdf")) {
      return yield* new OracleError({ what: `PDF HTTP ${response.status}` })
    }
    const pieces = yield* drawn(new Uint8Array(yield* response.arrayBuffer))
    const titles = Arr.filter(pieces, (p) => p.font === "F2 9" && p.x < 10 && !/\d/.test(p.text))
    const days = Arr.filter(pieces, (p) => p.font === "F2 9" && p.x > 200 && /^\s*\d{1,2}\*?$/.test(p.text))
    const read = yield* Effect.forEach(days, (p) => {
      // A day is drawn a few points into its month's column (its row's text starts at the column's left edge).
      const column = Math.floor((p.x - FIRST_COLUMN + 1) / COLUMN_STEP)
      const into = p.x - (FIRST_COLUMN + column * COLUMN_STEP)
      const title = Arr.reduce(titles, undefined as Drawn | undefined, (best, t) =>
        t.y >= p.y - 0.5 && (best === undefined || t.y < best.y) ? t : best)
      const date = PlainDate.fromParts({ year, month: column + 1, day: Number(p.text.trim().replace("*", "")) })
      if (column < 0 || column > 11 || into < -1 || into > COLUMN_STEP - 4 || title === undefined || date._tag === "None") {
        return Effect.fail(new OracleError({ what: "a day outside the month columns" }))
      }
      return Effect.succeed(`${date.value}|${title.text}`)
    })
    return { known: true, days: Arr.dedupe(read) }
  }).pipe(Effect.catchTags({ HttpClientError: (e) => Effect.fail(new OracleError({ what: `PDF ${e.reason._tag}` })) }))

const SITE = "https://www.omrin.nl"
const FORM = "/zelf-regelen/afvalkalender"

/**
 * Omrin's result page for the address, through the test's own session: its
 * own cookie handling (`Cookies.fromSetCookie`, sent back by hand), its own
 * token reading and its own form fields, sharing no code with the SDK. The
 * page must name the address sent in its download links.
 */
const oracleSession = (input: LiveSample.Sampled["input"]) =>
  Effect.gen(function*() {
    const client = (yield* HttpClient.HttpClient).pipe(
      HttpClient.mapRequest(HttpClientRequest.setHeader("User-Agent", USER_AGENT)),
      HttpClient.transformResponse(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }))
    )
    const form = yield* client.get(`${SITE}${FORM}`)
    const formHtml = yield* form.text
    const token = (name: string) => new RegExp(`name="${name}"[^>]*value="([^"]+)"`).exec(formHtml)?.[1]
    const verification = token("__RequestVerificationToken")
    const ufprt = token("ufprt")
    // The status in fixed words, so a 403 or 429 here sets the refusal latch (`LiveRefusal.isRefusal`).
    if (form.status !== 200) return yield* new OracleError({ what: `page form HTTP ${form.status}` })
    if (verification === undefined || ufprt === undefined) return yield* new OracleError({ what: "page form" })
    const postCode = input.postCode.replace(/\s/g, "").toUpperCase()
    const addition = omrinAddition(input)
    const sent = yield* client.post(`${SITE}${FORM}`, {
      headers: { Cookie: Cookies.toCookieHeader(form.cookies) },
      body: HttpBody.urlParams(UrlParams.fromInput({
        ZipCode: postCode,
        HouseNr: String(input.houseNumber),
        HouseNrAddition: addition,
        __RequestVerificationToken: verification,
        ufprt
      }))
    })
    if (sent.status !== 302) return yield* new OracleError({ what: `page post HTTP ${sent.status}` })
    const result = yield* client.get(`${SITE}${FORM}?step=1`, {
      headers: { Cookie: Cookies.toCookieHeader(Cookies.merge(form.cookies, sent.cookies)) }
    })
    const html = yield* result.text
    const rest = `&amp;houseNumber=${input.houseNumber}${addition === "" ? "" : `&amp;addition=${encodeURIComponent(addition)}`}&amp;year=`
    const named = [" ", "%20", "+"].some((space) => html.includes(`zipCode=${postCode.slice(0, 4)}${space}${postCode.slice(4)}${rest}`))
    if (result.status !== 200) return yield* new OracleError({ what: `page result HTTP ${result.status}` })
    if (!named) return yield* new OracleError({ what: "page for another address" })
    return { html, cookie: Cookies.toCookieHeader(Cookies.merge(form.cookies, sent.cookies)) }
  }).pipe(Effect.catchTags({ HttpClientError: (e) => Effect.fail(new OracleError({ what: `page ${e.reason._tag}` })) }))

export const oraclePage = (input: LiveSample.Sampled["input"]) => Effect.map(oracleSession(input), (session) => session.html)

/** A unit's shape, by what PDOK gives it: a letter, an addition, or both. Counts only. */
export const unitShape = (input: LiveSample.Sampled["input"]) =>
  input.houseLetter !== "" && input.addition !== "" ? "letterAndAddition" : input.houseLetter !== "" ? "letter" : "addition"

/**
 * Why Omrin refuses a unit's PDF (`oracleUnavailable`), as counts only: the
 * unit's shape, and the status of the page's own "Afvalkalender" link for
 * this year (its href exactly, entities decoded) asked inside the page's
 * session and without it. Diagnostic only: it decides nothing. It never
 * fails: any failure of its own (an {@link OracleError} from the page session,
 * an HTTP error, a defect) is recorded as a fixed word with the failure's tag
 * ({@link diagnosed}), so the unit stays `oracleUnavailable` whatever the
 * diagnosis does.
 *
 * On purpose it records a refusal as text and never sets the refusal latch
 * (`latch`): a 403 or 429 from its PDF link is the status it is there to read
 * (VERIFICATION.md, "units whose PDF Omrin refuses"), and its page session's
 * failure is kept as the tag alone. A refusal of the whole client still stops
 * the run at the next home's own lookup, form, result page or PDF.
 */
const unitPdfDiagnosis = (input: LiveSample.Sampled["input"], year: number) =>
  diagnosed(unitShape(input), Effect.gen(function*() {
    const client = (yield* HttpClient.HttpClient).pipe(
      HttpClient.mapRequest(HttpClientRequest.setHeader("User-Agent", USER_AGENT)),
      HttpClient.transformResponse(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }))
    )
    const session = yield* oracleSession(input)
    const hrefs = Arr.map(Array.from(session.html.matchAll(/href="(\/api\/CalendarPdf\?[^"]*)"/g)), (m) => (m[1] ?? "").replace(/&amp;/g, "&"))
    const link = Arr.findFirst(hrefs, (href) => href.endsWith(`year=${year}`))
    if (Option.isNone(link)) return `${unitShape(input)}: page has no ${year} link`
    const status = (headers: Record<string, string>) =>
      client.get(`${SITE}${link.value}`, { headers }).pipe(
        Effect.map((response) => String(response.status)),
        Effect.catchTags({ HttpClientError: (e) => Effect.succeed(e.reason._tag) }),
        Effect.tap(() => Effect.sleep("1 second"))
      )
    const inSession = yield* status({ Cookie: session.cookie })
    const without = yield* status({})
    return `${unitShape(input)}: page link ${inSession} in its session, ${without} without`
  }))

/**
 * A diagnosis that cannot fail: its own failure becomes
 * `<shape>: diagnosis failed (<tag>)`, the error's tag, `defect` or
 * `interrupted`, never its message, so it records counts only and never
 * decides a home's outcome.
 */
export const diagnosed = <R>(shape: string, diagnosis: Effect.Effect<string, { readonly _tag: string }, R>): Effect.Effect<string, never, R> =>
  Effect.catchCause(diagnosis, (cause) =>
    Effect.succeed(`${shape}: diagnosis failed (${
      Option.match(Cause.findErrorOption(cause), {
        onNone: () => (Cause.hasDies(cause) ? "defect" : "interrupted"),
        onSome: (error) => error._tag
      })
    })`))

/** Require both publication markers so a changed or incomplete page cannot excuse a missing PDF. */
const onlyCurrentYear = (page: string, year: number) => {
  const tabs = Array.from(page.matchAll(/<label for="tab\d+">([^<]*)<\/label>/g), (m) => m[1]?.trim())
  const links = Array.from(page.matchAll(/href="(\/api\/CalendarPdf\?[^"]*)"/g), (m) => m[1])
  return tabs.length === 1 && tabs[0] === String(year) && links.length > 0 &&
    links.every((href) => href?.endsWith(`&amp;year=${year}`))
}

/**
 * The oracle: every day Omrin's PDFs list for the address from today, for this
 * year and the next, as `date|key`. A year Omrin has not dated adds no day,
 * here as in Kliko. Each stream is named by {@link oracleKey}, from the notes
 * of the dated blocks of its title on Omrin's own result page for the address
 * ({@link oraclePage}).
 */
const pdfDays = (input: LiveSample.Sampled["input"], today: string) =>
  Effect.gen(function*() {
    const year = Number(today.slice(0, 4))
    const years = yield* Effect.forEach([year, year + 1], (y) => Effect.tap(pdfYear(input, y), () => Effect.sleep("1 second")))
    const known = years[0]!.known
    const singleYear = known !== years[1]!.known
    if (singleYear && (!known || today.slice(5, 7) === "12")) {
      return yield* new OracleError({ what: "the PDF knows the address for one year only" })
    }
    const titled = Arr.filter(Arr.flatMap(years, (y) => y.days), (d) => d.slice(0, 10) >= today)
    // A year whose days are all past still says whether it leaves paper out.
    if (!known || (!singleYear && !Arr.some(years, (y) => y.days.length > 0))) {
      return { known, days: titled, notes: Option.none<Record<string, ReadonlyArray<string>>>(), paperLeftOut: false, dropOffs: [] as ReadonlyArray<string> }
    }
    const page = yield* oraclePage(input)
    if (singleYear && !onlyCurrentYear(page, year)) {
      return yield* new OracleError({ what: "the page does not confirm a current-year calendar only" })
    }
    const notes = oracleNotesOf(page)
    // A PDF day is named from the notes of the page's dated blocks of its title, never from an undated block's.
    const dated = oracleNotesOf(page, true)
    return {
      known,
      notes: Option.some(notes),
      dropOffs: oracleDropOffs(dated),
      paperLeftOut: leavesPaperOut(Arr.flatMap(years, (y) => y.days), page),
      days: Arr.dedupe(Arr.map(titled, (d) => {
        const title = d.slice(11)
        return `${d.slice(0, 10)}|${oracleKey(title, dated[title] ?? notes[title] ?? [])}`
      }))
    }
  })

interface Tallies {
  readonly seen: Array<string>
  /** Names Kliko left to the collector that the oracle read as a drop-off at the same home. */
  readonly dropOffs: Array<string>
  readonly fidelity: Array<string>
  readonly empty: Array<"emptyOnBoth" | "emptyInKlikoOnly">
  /** Milliseconds each address Kliko found took to find (lookup, form and result page): timing only. */
  readonly findMs: Array<number>
  readonly noScheduleWhy: Array<NoScheduleWhy>
  readonly unitPdf: Array<string>
  readonly diffKeys: Array<string>
  /** Ermelo: whether Kliko says paper is left out, against the oracle's own reading. */
  readonly paperNotes: Array<"said" | "missing" | "wrong">
  /** For each home: the kerbside types that stop while another goes on (`CoreTesting.stoppedTypes`); Ermelo's paper is expected here. */
  readonly stopped: Array<ReadonlyArray<string>>
}

/**
 * How a home's days differ from the PDF's, by stream key only: for each day
 * in one and not the other, the PDF's keys that day against Kliko's.
 */
export const diffKeys = (published: ReadonlyArray<string>, shown: ReadonlyArray<string>): string => {
  const keysOn = (days: ReadonlyArray<string>, date: string) =>
    Arr.dedupe(Arr.map(Arr.filter(days, (d) => d.slice(0, 10) === date), (d) => d.slice(11))).join("+")
  const dates = Arr.dedupe(Arr.map([...Arr.difference(published, shown), ...Arr.difference(shown, published)], (d) => d.slice(0, 10)))
  return Arr.dedupe(Arr.map(dates, (date) => `${keysOn(published, date) || "none"} -> ${keysOn(shown, date) || "none"}`)).join("; ")
}

/**
 * Why a home Kliko finds has no bin at the door, from the streams on Omrin's
 * own result page (the oracle's reading): a bin stream whose note sends
 * residents to a shared container, a bin stream listed with no day, or no bin
 * stream at all. Counts only.
 */
type NoScheduleWhy = "binAtSharedContainer" | "binListedUndated" | "noBinStream"

/** The page's bin streams, by the oracle's own table (Christmas trees are a round, not a bin). */
const BIN_TITLES = Arr.filter(Object.keys(ORACLE_KEYS), (title) => title !== "Kerstbomen")

export const noScheduleWhy = (notes: Record<string, ReadonlyArray<string>>): NoScheduleWhy => {
  const bins = Arr.filter(Object.keys(notes), (title) => BIN_TITLES.includes(title))
  return Arr.some(bins, (title) => oracleKey(title, notes[title] ?? []) === title)
    ? "binAtSharedContainer"
    : bins.length > 0
    ? "binListedUndated"
    : "noBinStream"
}

/**
 * What Kliko says of left-out paper against the oracle's reading, for the one municipality where it may say it.
 * None when neither has anything to say.
 */
export const paperNote = (home: { readonly code: string | undefined; readonly said: boolean; readonly leftOut: boolean }) => {
  const leftOut = home.leftOut && home.code === PAPER_LEFT_OUT.code
  return home.said && leftOut ? "said" : leftOut ? "missing" : home.said ? "wrong" : undefined
}

/**
 * The verdict on next year's days, with the owner's one exception (23 December 2026): a home in Ermelo whose only
 * collection at the door is paper, where the oracle finds paper left out of 2027 and Kliko says so.
 */
export const excused = (
  verdict: ReturnType<typeof CoreTesting.calendarOf>,
  note: ReturnType<typeof paperNote>,
  regular: ReadonlyArray<string>
) => (verdict === "thisYearOnly" && note === "said" && regular.every((key) => key === "PAPER") ? "paperLeftOut" as const : verdict)

const classify = (code: string | undefined, sampled: LiveSample.Sampled, tallies: Tallies) =>
  Effect.gen(function*() {
    const calendar = yield* Calendar.Calendar
    const today = yield* PlainDate.today()
    const started = yield* Clock.currentTimeMillis
    const resolved = yield* Effect.result(calendar.resolve(sampled.input))
    if (resolved._tag === "Success") tallies.findMs.push((yield* Clock.currentTimeMillis) - started)
    if (resolved._tag === "Failure") {
      const error = resolved.failure
      if (error._tag !== "AddressNotFound" && error._tag !== "AmbiguousAddress") return yield* Effect.fail(error)
      // Kliko says "not found": Omrin's PDF must refuse it too.
      const pdf = yield* pdfDays(sampled.input, today)
      if (pdf.known) return "pdfFindsKlikoMisses" satisfies Outcome
      return (sampled.hasSuffix ? "missedSuffix" : "missedPlain") satisfies Outcome
    }
    const at = resolved.success
    if (at.collector.id !== "omrin") return "elsewhere" satisfies Outcome
    const to = PlainDate.addDays(today, 400)
    // A failure is Kliko's, not the oracle's: it carries where Omrin's answer broke (`issue`) to `LiveOutcome` below.
    const all = yield* calendar.pickups(at, { from: CoreTesting.lookBack(today), to })
    const pickups = Arr.filter(all, (p) => p.date >= today)
    const shown = Arr.dedupe(Arr.map(pickups, (p) => `${p.date}|${PickupType.key(p.type)}`))
    const pdf = yield* pdfDays(sampled.input, today)
    // Some units' PDFs answer 400 while their page has a calendar: no oracle for them (the owner's decision, 16 December 2026).
    if (!pdf.known && sampled.hasSuffix) {
      tallies.unitPdf.push(yield* unitPdfDiagnosis(sampled.input, Number(today.slice(0, 4))))
      return "oracleUnavailable" satisfies Outcome
    }
    if (!pdf.known) return "pdfRefusesFound" satisfies Outcome
    // The days just past count too: a home whose bins stopped then is "this year only", not a home without bins.
    const regular = Arr.filter(all, (p) => PickupType.isKerbside(p.type))
    // Read before any tally, so a failed page read retried leaves no count behind.
    const why = regular.length > 0
      ? Option.none<NoScheduleWhy>()
      : Option.some(noScheduleWhy(Option.isSome(pdf.notes) ? pdf.notes.value : oracleNotesOf(yield* oraclePage(sampled.input))))
    // Kliko's own second read, so only where it can say something; before any tally, as above.
    const said = code === PAPER_LEFT_OUT.code &&
      Arr.some(yield* calendar.unresolved(at, { from: today, to }), (u) => u.reason === "no_further_days" && PickupType.key(u.type) === "PAPER")
    const note = paperNote({ code, said, leftOut: pdf.paperLeftOut })
    if (note !== undefined) tallies.paperNotes.push(note)
    if (shown.length === 0) tallies.empty.push(pdf.days.length === 0 ? "emptyOnBoth" : "emptyInKlikoOnly")
    const published = Arr.filter(pdf.days, (d) => d.slice(0, 10) <= to)
    const fidelity = CoreTesting.compareDays(published, shown)
    tallies.fidelity.push(fidelity)
    // Which streams differ, by key only (no date, nothing of the address): "PDF key -> Kliko key" for the same day.
    if (fidelity !== "same") tallies.diffKeys.push(diffKeys(published, shown))
    const unknownHere = Arr.map(Arr.filter(pickups, (p) => PickupType.PickupType.guards.Unknown(p.type)), (p) => PickupType.key(p.type))
    // A stream the oracle itself read as a drop-off at this home is reported apart, never as unmapped.
    tallies.seen.push(...unmappedToJudge(unknownHere, pdf.dropOffs))
    tallies.dropOffs.push(...Arr.filter(unknownHere, (name) => pdf.dropOffs.includes(name)))
    if (Option.isSome(why)) {
      tallies.noScheduleWhy.push(why.value)
      return "noSchedule" satisfies Outcome
    }
    const verdict = CoreTesting.calendarOf(regular, today, CoreTesting.windowAt(calendar.collectors, at))
    tallies.stopped.push(CoreTesting.stoppedTypes(regular, today, CoreTesting.windowAt(calendar.collectors, at)))
    return excused(verdict, note, Arr.map(regular, (p) => PickupType.key(p.type))) satisfies Outcome
  }).pipe(
    Effect.catch((error): Effect.Effect<Outcome> =>
      Effect.succeed(
        // Our own fixed wording, never response content: safe to count.
        error._tag === "CollectorUnavailable"
          ? LiveOutcome.failed(error) satisfies Outcome
          : error._tag === "OracleError"
          ? `failed:oracle ${error.what}` satisfies Outcome
          : `failed:${error._tag}` satisfies Outcome
      ))
  )

/** Count, median and slowest of some durations in milliseconds: no address, timing only. */
const msSummary = (ms: ReadonlyArray<number>) => {
  const sorted = Arr.sort(ms, Order.Number)
  return { n: sorted.length, p50: sorted[Math.floor(sorted.length / 2)] ?? 0, max: sorted[sorted.length - 1] ?? 0 }
}

const count = (outcomes: ReadonlyArray<Outcome>, outcome: Outcome) => Arr.filter(outcomes, (o) => o === outcome).length

/** The wait after each home (nine to thirteen requests): about one request a second on average, at most. */
const PACE = "8 seconds"

/**
 * Set by Omrin's first HTTP 403 or 429 in this file, from its lookup, its form, its result page or its PDF: nothing
 * after it is asked (`LiveRefusal`). Omrin never answers either for one address: an unknown address is the lookup's
 * 204 or Omrin's unknown-address page (`src/operations/session.ts`), an address the PDF does not know is a 400, and so
 * is a unit whose PDF Omrin refuses (VERIFICATION.md, "units whose PDF Omrin refuses"); a 403 is a block of the whole
 * client (`.github/live-check.md`, "Every Omrin test fails with … HTTP 403").
 * Also set once three lookups in a row fail on `network` or `timeout` (`LiveRefusal.UNREACHABLE_AFTER`): the rest of
 * the file is stopped as unreachable, an outage, instead of each test running to its limit.
 */
const latch = LiveRefusal.makeLatch("Omrin")

/** Asks about `samples` random addresses in an area, one at a time; returns counts only. */
/** At most this many draws per home wanted: an area that cannot be compared fails instead of drawing forever. */
const MAX_DRAWS_PER_HOME = 3

/** The most drawn units whose PDF Omrin refuses, as a share of the drawn units (the owner's decision, 16 December 2026). */
const MAX_UNAVAILABLE_SHARE = 1 / 5

/**
 * Draws random addresses in an area one at a time until `samples` homes are
 * actually compared with Omrin's PDF (an address Kliko does not find, or a
 * unit whose PDF Omrin refuses, counts as drawn but not compared). Returns
 * counts only.
 */
const sample = (area: LiveSample.Area, samples: number) =>
  Effect.gen(function*() {
    const tallies: Tallies = { seen: [], dropOffs: [], fidelity: [], empty: [], findMs: [], noScheduleWhy: [], unitPdf: [], diffKeys: [], paperNotes: [], stopped: [] }
    // After a refusal nothing more is drawn, and a later municipality is stopped by it (`drawHomes`).
    const drawn = yield* drawHomes({
      samples,
      maxDraws: samples * MAX_DRAWS_PER_HOME,
      refusal: latch,
      compared: () => tallies.fidelity.length,
      pace: PACE,
      drawOne: LiveSample.someAddress(area).pipe(
        Effect.flatMap((s) =>
          Effect.map(latch.ask(classify(area.code, s, tallies)), (retried) => ({ retried, hasSuffix: s.hasSuffix }))
        )
      )
    })
    const outcomes = CoreTesting.outcomesOf(Arr.map(drawn, (x) => x.retried))
    return {
      wanted: samples,
      compared: tallies.fidelity.length,
      tried: outcomes.length,
      withSuffix: Arr.filter(drawn, (x) => x.hasSuffix).length,
      nextYear: count(outcomes, "nextYear"),
      thisYearOnly: count(outcomes, "thisYearOnly"),
      paperLeftOut: count(outcomes, "paperLeftOut"),
      paperNotes: Arr.filter(tallies.paperNotes, (n) => n === "said").length,
      paperNotesWrong: Arr.filter(tallies.paperNotes, (n) => n !== "said").length,
      stoppedTypes: CoreTesting.countStopped(tallies.stopped),
      noSchedule: count(outcomes, "noSchedule"),
      noScheduleAtSharedContainer: Arr.filter(tallies.noScheduleWhy, (w) => w === "binAtSharedContainer").length,
      noScheduleBinUndated: Arr.filter(tallies.noScheduleWhy, (w) => w === "binListedUndated").length,
      noScheduleNoBinStream: Arr.filter(tallies.noScheduleWhy, (w) => w === "noBinStream").length,
      elsewhere: count(outcomes, "elsewhere"),
      missedPlain: count(outcomes, "missedPlain"),
      missedSuffix: count(outcomes, "missedSuffix"),
      pdfFindsKlikoMisses: count(outcomes, "pdfFindsKlikoMisses"),
      pdfRefusesFound: count(outcomes, "pdfRefusesFound"),
      oracleUnavailable: count(outcomes, "oracleUnavailable"),
      unitPdf: tallies.unitPdf,
      diffKeys: tallies.diffKeys,
      emptyOnBoth: Arr.filter(tallies.empty, (e) => e === "emptyOnBoth").length,
      emptyInKlikoOnly: Arr.filter(tallies.empty, (e) => e === "emptyInKlikoOnly").length,
      failed: Arr.filter(outcomes, (o) => o.startsWith("failed:")),
      flaky: CoreTesting.flakyOf(Arr.map(drawn, (x) => x.retried)),
      unknownTypes: Arr.dedupe(tallies.seen),
      dropOffTypes: Arr.dedupe(tallies.dropOffs),
      samePdfDays: Arr.filter(tallies.fidelity, (f) => f === "same").length,
      findMs: msSummary(tallies.findMs),
      differentDays: Arr.filter(tallies.fidelity, (f) => f !== "same")
    }
  })

const timeoutFor = (samples: number) => 120_000 + samples * MAX_DRAWS_PER_HOME * 25_000
const SAMPLES = Number(process.env["KLIKO_LIVE_SAMPLES"] ?? "4")

/** Counts only: one JSON line per municipality, for VERIFICATION.md and the nightly summary. */
const report = (line: Record<string, unknown>) => LiveSample.report({ entry: "omrin", ...line })

type Tally = Effect.Success<ReturnType<typeof sample>>

/** What every municipality must show (AGENTS.md, "Add a municipality to a registry only after …"). */
export const faithful = (tally: Tally) => {
  assert.deepStrictEqual(tally.failed, [], "no lookup failed")
  assert.deepStrictEqual(tally.differentDays, [], "Kliko shows exactly the days and streams Omrin's PDF shows")
  assert.strictEqual(tally.pdfFindsKlikoMisses, 0, "no address Omrin's PDF knows is 'not found' in Kliko")
  assert.strictEqual(tally.pdfRefusesFound, 0, "every address Kliko finds without a letter or addition is compared with Omrin's PDF")
  assert.isAtLeast(tally.compared, tally.wanted, "enough homes were compared with Omrin's PDF")
  assert.isAtMost(tally.oracleUnavailable, tally.withSuffix * MAX_UNAVAILABLE_SHARE, "at most 1 in 5 drawn units has no PDF")
  assert.strictEqual(tally.emptyInKlikoOnly, 0, "every home Kliko answers 'no kerbside pickups' has no day in Omrin's PDF either")
  assert.strictEqual(tally.elsewhere, 0, "no address resolves at another collector")
  assert.strictEqual(tally.thisYearOnly, 0, "no address has pickups this year but none next year")
  assert.strictEqual(tally.paperNotesWrong, 0, "Kliko says Ermelo's paper is left out of 2027 exactly where Omrin's calendar leaves it out")
  // An unmapped stream is "check with your collector": a new one must be looked at, not passed quietly.
  assert.deepStrictEqual(Arr.difference(tally.unknownTypes, KNOWN_UNMAPPED), [], "every stream Omrin dates is mapped or known")
}

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: every served municipality", () => {
  // Nothing served yet: a skipped test, so the nightly summary never counts it as a pass.
  if (entry.served.length === 0) it.skip("none served yet", () => {})
  it.live.each(entry.served)("$name", (municipality) =>
    Effect.gen(function*() {
      const tally = yield* sample({ code: municipality.code }, yield* LiveSample.samplesWanted)
      report({ code: municipality.code, ...tally })
      faithful(tally)
      assert.isAbove(tally.nextYear, 0, "random addresses here resolve with next year's pickups")
    }).pipe(Effect.provide(stack)), timeoutFor(SAMPLES))
})

/** Neighbours Omrin does not collect for: its lookup must not know their addresses. */
const NEIGHBOURS = [
  { code: "1900", name: "Súdwest-Fryslân" },
  { code: "0090", name: "Smallingerland" },
  { code: "1970", name: "Noardeast-Fryslân" },
  { code: "0096", name: "Vlieland" },
  // Around Omrin's Groningen municipalities.
  { code: "0014", name: "Groningen" },
  { code: "1952", name: "Midden-Groningen" },
  { code: "1895", name: "Oldambt" },
  { code: "0037", name: "Stadskanaal" },
  // Around Omrin's Gelderland municipalities.
  { code: "0273", name: "Putten" },
  { code: "0244", name: "Hattem" }
]

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: neighbours never reach Omrin", () => {
  it.live.each(NEIGHBOURS)("$name is not Omrin's", ({ code }) =>
    Effect.gen(function*() {
      const collector = toCollector(entry, yield* Omrin)
      const outcomes = yield* Effect.forEach(Arr.makeBy(4, () => code), (c) =>
        LiveSample.someAddress({ code: c }).pipe(
          Effect.flatMap((s) => Effect.orDie(Address.toQuery(s.input))),
          // Guarded: Omrin's 403 or 429 stops the file (`latch`), a stopped lookup asks nothing.
          Effect.flatMap((query) =>
            latch.guard(collector.findAddresses(query).pipe(
              // Reduced to a tag first: a surprise success would otherwise print the address.
              Effect.map(() => "found"),
              Effect.catch((error) => Effect.succeed(error._tag === "CollectorUnavailable" ? LiveOutcome.failed(error) : error._tag))
            ))),
          // An ordinary PDOK draw failure (no address after its tries) is the neighbour's outcome, as before 25 December
          // 2026. PDOK refusing a draw (403, 429) fails the test as itself: never counted as a neighbour's answer.
          Effect.catchIf((error) => !LiveSample.isRefused(error), (error) =>
            Effect.succeed(typeof error === "object" && error !== null && "_tag" in error ? String(error._tag) : "error")),
          Effect.tap(() => latch.halted() ? Effect.void : Effect.sleep("1 second"))
        ))
      report({ code, stratum: "neighbour", notFound: Arr.filter(outcomes, (o) => o === "AddressNotFound").length, tried: outcomes.length })
      assert.deepStrictEqual(outcomes, ["AddressNotFound", "AddressNotFound", "AddressNotFound", "AddressNotFound"])
    }).pipe(Effect.provide(Layer.merge(sdk, http))), 90_000)
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: Omrin's own answers", () => {
  it.live("a house number that does not exist, and a unit that does not exist, are AddressNotFound", () =>
    Effect.gen(function*() {
      const sampled = yield* LiveSample.someAddress({ code: "0080" }) // Leeuwarden
      const collector = toCollector(entry, yield* Omrin)
      // No real address has the number 99999 or the addition ZZ9: Omrin must not answer for either.
      const outcomes = yield* Effect.forEach([{ houseNumber: "99999" }, { houseNumber: sampled.input.houseNumber, addition: "ZZ9" }], (input) =>
        Effect.orDie(Address.toQuery({ postCode: sampled.input.postCode, ...input })).pipe(
          Effect.flatMap((query) =>
            latch.guard(collector.findAddresses(query).pipe(
              Effect.map(() => "found"),
              Effect.catch((e) => Effect.succeed(e._tag === "CollectorUnavailable" ? LiveOutcome.failed(e) : e._tag))
            ))),
          Effect.tap(() => latch.halted() ? Effect.void : Effect.sleep("1 second"))
        ))
      assert.deepStrictEqual(outcomes, ["AddressNotFound", "AddressNotFound"])
    }).pipe(Effect.provide(Layer.merge(sdk, http))), 30_000)
})

describe("the oracle's own reading of streams (offline)", () => {
  const truck = "Lever chemisch afval op de aangegeven datum in bij de inzamelauto in de buurt."
  const booked = "Meld chemisch afval minimaal 2 werkdagen voor de aangegeven datum aan."
  const shared = "Restafval kan in de dichtstbijzijnde verzamelvoorziening."

  it("names a unit's shape by what PDOK gives it", () => {
    const at = (houseLetter: string, addition: string) => ({ postCode: "0000ZZ", houseNumber: 1, houseLetter, addition })
    assert.strictEqual(unitShape(at("A", "")), "letter")
    assert.strictEqual(unitShape(at("", "2")), "addition")
    assert.strictEqual(unitShape(at("A", "2")), "letterAndAddition")
  })

  it.effect("a unit's PDF diagnosis never fails, whatever fails inside it", () =>
    Effect.gen(function*() {
      assert.strictEqual(yield* diagnosed("letter", Effect.succeed("letter: page link 400 in its session, 400 without")), "letter: page link 400 in its session, 400 without")
      assert.strictEqual(yield* diagnosed("addition", new OracleError({ what: "page for another address" })), "addition: diagnosis failed (OracleError)")
      assert.strictEqual(yield* diagnosed("letter", Effect.die(new OracleError({ what: "page form" }))), "letter: diagnosis failed (defect)")
      assert.strictEqual(yield* diagnosed("letter", Effect.interrupt), "letter: diagnosis failed (interrupted)")
    }))

  it("reads paper as left out of 2027 only where the year has days, none for paper, and no shared container for it", () => {
    const tabs = (note: string) =>
      `<label for="tab0">2026</label><h3 data-toggle-title> Oud papier en karton <div class='t' role='tooltip'>Zet het aan de weg.<div data-popper-arrow></div></div></h3>` +
      `<label for="tab1">2027</label>${note === "" ? "" : `<h3 data-toggle-title> Oud papier en karton <div class='t' role='tooltip'>${note}<div data-popper-arrow></div></div></h3>`}`
    const paper = "2026-12-07 Oud papier en karton"
    const other = "2027-01-05 Grofvuil"
    assert.isTrue(leavesPaperOut([paper, other], tabs("")))
    assert.isTrue(leavesPaperOut([paper, other], tabs("Zet het aan de weg.")))
    assert.isFalse(leavesPaperOut([paper], tabs("")))
    assert.isFalse(leavesPaperOut([paper, other, "2027-01-08 Oud papier en karton"], tabs("")))
    assert.isFalse(leavesPaperOut([paper, other], tabs("Papier kan in de dichtstbijzijnde verzamelvoorziening.")))
    // Only the tab for 2027 counts: a shared container in 2026 says nothing about it.
    assert.isTrue(leavesPaperOut([other], tabs("").replace("Zet het aan de weg.", "Papier kan in de dichtstbijzijnde verzamelvoorziening.")))
  })

  it("excuses a home without next year's days only for Ermelo's left-out paper that Kliko tells it about", () => {
    const at = (code: string, said: boolean, leftOut: boolean) => paperNote({ code, said, leftOut })
    assert.strictEqual(at("0233", true, true), "said")
    assert.strictEqual(at("0233", false, true), "missing")
    assert.strictEqual(at("0233", true, false), "wrong")
    assert.strictEqual(at("0269", true, true), "wrong")
    assert.isUndefined(at("0233", false, false))
    assert.isUndefined(at("0269", false, true))
    assert.strictEqual(excused("thisYearOnly", "said", ["PAPER", "PAPER"]), "paperLeftOut")
    assert.strictEqual(excused("thisYearOnly", "said", ["PAPER", "GREY"]), "thisYearOnly")
    Arr.forEach(["missing", "wrong", undefined] as const, (note) => assert.strictEqual(excused("thisYearOnly", note, ["PAPER"]), "thisYearOnly"))
    assert.strictEqual(excused("nextYear", "said", ["PAPER"]), "nextYear")
    assert.strictEqual(excused("noSchedule", "said", []), "noSchedule")
  })

  it("fails a municipality on a home without next year's days, or on a wrong or missing word about paper", () => {
    const good: Tally = {
      wanted: 1, compared: 1, tried: 1, withSuffix: 0, nextYear: 0, thisYearOnly: 0, paperLeftOut: 1, paperNotes: 1, paperNotesWrong: 0, stoppedTypes: {},
      noSchedule: 0, noScheduleAtSharedContainer: 0, noScheduleBinUndated: 0, noScheduleNoBinStream: 0, elsewhere: 0, missedPlain: 0,
      missedSuffix: 0, pdfFindsKlikoMisses: 0, pdfRefusesFound: 0, oracleUnavailable: 0, unitPdf: [], diffKeys: [], emptyOnBoth: 0,
      emptyInKlikoOnly: 0, failed: [], flaky: [], unknownTypes: [], dropOffTypes: [], samePdfDays: 1, findMs: { n: 1, p50: 1, max: 1 }, differentDays: []
    }
    faithful(good)
    assert.throws(() => faithful({ ...good, thisYearOnly: 1 }), /none next year/)
    assert.throws(() => faithful({ ...good, paperNotesWrong: 1 }), /paper/)
  })

  it("says how a home's days differ by stream key alone", () => {
    assert.strictEqual(diffKeys(["2027-01-05|GREEN", "2027-01-06|PAPER"], ["2027-01-05|Biobak", "2027-01-06|PAPER"]), "GREEN -> Biobak")
    assert.strictEqual(diffKeys(["2027-01-05|GREEN"], []), "GREEN -> none")
  })

  it("says why a home has no bin at the door, from its page's streams", () => {
    const putOut = "Zet de Sortibak op de aangegeven datum voor 7.00 uur aan de weg."
    assert.strictEqual(noScheduleWhy({ "Restafval": [shared], "Grofvuil": [] }), "binAtSharedContainer")
    assert.strictEqual(noScheduleWhy({ "Sortibak": [putOut], "Restafval": [shared] }), "binAtSharedContainer")
    assert.strictEqual(noScheduleWhy({ "Sortibak": [putOut], "Grofvuil": [] }), "binListedUndated")
    assert.strictEqual(noScheduleWhy({ "Kerstbomen": [], "Grofvuil": [], "Chemisch afval": [booked] }), "noBinStream")
    assert.strictEqual(noScheduleWhy({}), "noBinStream")
  })

  it("names a stream by its name where the name settles it", () => {
    assert.strictEqual(oracleKey("Restafvalcontainers", [Testing.NOTES["Restafvalcontainers"] ?? ""]), "GREY")
    assert.strictEqual(oracleKey("Sortibak", []), "GREY_PACKAGES")
    assert.strictEqual(oracleKey("Textiel", []), "Textiel")
    assert.notInclude(KNOWN_UNMAPPED, "Restafvalcontainers")
    assert.strictEqual(oracleKey("Biobak op afroep", []), "Biobak op afroep")
    assert.include(KNOWN_UNMAPPED, "Biobak op afroep")
  })

  it("names chemical waste a drop-off only when its note names the truck", () => {
    Arr.forEach(["Chemisch afval", "Klein chemisch afval"], (name) => {
      assert.strictEqual(oracleKey(name, [truck]), "MOBILE_DROP_OFF")
      assert.strictEqual(oracleKey(name, [booked]), name)
      assert.strictEqual(oracleKey(name, []), name)
      assert.strictEqual(oracleKey(name, [truck, booked]), name)
      assert.include(KNOWN_UNMAPPED, name)
    })
  })

  it("names a stream at a shared container only by its name", () => {
    assert.strictEqual(oracleKey("Restafval", [shared]), "Restafval")
    assert.strictEqual(oracleKey("GFT afval", ["Gft-afval + etensresten kunnen in de dichtstbijzijnde verzamelcontainer."]), "GFT afval")
    assert.strictEqual(oracleKey("Oud papier en karton", ["Papier en karton kan in de dichtstbijzijnde Verzamelvoorziening."]), "Oud papier en karton")
    assert.strictEqual(oracleKey("Restafval", ["Zet de grijze container op de aangegeven datum voor 7.00 uur aan de weg."]), "GREY")
  })

  it("reads each stream's note from a result page, entities decoded", () => {
    const pageOf = (houseNumber: number) =>
      oracleNotesOf(Testing.resultPage(Testing.defaultHomes, Option.some({ zipCode: "0000ZZ", houseNumber: String(houseNumber), addition: "" })))
    const five = pageOf(5)
    assert.deepStrictEqual(five["GFT afval"], ["Gft-afval + etensresten kunnen in de dichtstbijzijnde verzamelcontainer."])
    assert.strictEqual(oracleKey("Restafval", five["Restafval"] ?? []), "Restafval")
    assert.strictEqual(oracleKey("Chemisch afval", five["Chemisch afval"] ?? []), "Chemisch afval")
    const one = pageOf(1)
    assert.strictEqual(oracleKey("Chemisch afval", one["Chemisch afval"] ?? []), "MOBILE_DROP_OFF")
    assert.deepStrictEqual(one["Textiel"], ["Lever herbruikbaar textiel in of meld het aan bij de Estafette."])
    const six = pageOf(6)
    assert.deepStrictEqual(six["Biobak extra route"], ["Zet de Biobak op de aangegeven datum voor 7.00 uur aan de weg."])
    assert.strictEqual(oracleKey("Oud papier en karton", six["Oud papier en karton"] ?? []), "Oud papier en karton")
    assert.strictEqual(oracleKey("Restafvalcontainers", six["Restafvalcontainers"] ?? []), "GREY")
  })

  it("excuses a name from the unmapped check only where the oracle read a drop-off at that home", () => {
    const bring = "Breng oud papier en karton op de aangegeven datum naar het Testplein waar een container van de Testvereniging staat."
    const putOut = "Zet de papiercontainer op de aangegeven datum voor 7.30 uur aan de weg."
    const block = (title: string, note: string, cell: string) =>
      `<div class="toggle__item" data-toggle-item><h3 class="toggle__title" data-toggle-title> ${title} ` +
      `<div class='tooltip-container' role='tooltip'>${note}<div data-popper-arrow></div></div></h3>` +
      `<table class="table table--calendar-mobile"><tbody><tr><td>${cell}</td></tr></tbody></table></div>`
    const elburg = block("Oud papier en karton", bring, "\n 5\n") + block("Oud papier en karton", "Papier en karton kan in de dichtstbijzijnde verzamelvoorziening.", "\n")
    assert.deepStrictEqual(oracleDropOffs(oracleNotesOf(elburg, true)), ["Oud papier en karton"])
    // A bin at the door, an undated drop-off note, or a put-out sentence beside the drop-off: no drop-off.
    assert.deepStrictEqual(oracleDropOffs(oracleNotesOf(block("Oud papier en karton", putOut, "\n 5\n"), true)), [])
    assert.deepStrictEqual(oracleDropOffs(oracleNotesOf(block("Oud papier en karton", bring, "\n"), true)), [])
    assert.deepStrictEqual(oracleDropOffs(oracleNotesOf(block("Oud papier en karton", `${putOut} ${bring}`, "\n 5\n"), true)), [])
    // Only that home's drop-offs are excused; the same name elsewhere is still judged.
    assert.deepStrictEqual(unmappedToJudge(["Oud papier en karton", "Grofvuil"], ["Oud papier en karton"]), ["Grofvuil"])
    assert.deepStrictEqual(unmappedToJudge(["Oud papier en karton", "Grofvuil"], []), ["Oud papier en karton", "Grofvuil"])
    assert.notInclude(KNOWN_UNMAPPED, "Oud papier en karton")
  })

  it("names a title listed twice in a year from its dated block's note, never from the undated one's", () => {
    const putOut = "Zet het papier op de aangegeven datum voor 7.30 uur aan de weg."
    const atContainer = "Papier en karton kan in de dichtstbijzijnde verzamelvoorziening."
    const block = (note: string, cell: string) =>
      `<div class="toggle__item" data-toggle-item><h3 class="toggle__title" data-toggle-title> Oud papier en karton ` +
      `<div class='tooltip-container' role='tooltip'>${note}<div data-popper-arrow></div></div></h3>` +
      `<table class="table table--calendar-mobile"><tbody><tr><td>${cell}</td></tr></tbody></table></div>`
    const page = block(putOut, "\n 5\n") + block(atContainer, "\n")
    // Every note still counts for why a home has no bin; only the dated block's names the days.
    assert.deepStrictEqual(oracleNotesOf(page)["Oud papier en karton"], [putOut, atContainer])
    assert.deepStrictEqual(oracleNotesOf(page, true)["Oud papier en karton"], [putOut])
    assert.strictEqual(oracleKey("Oud papier en karton", oracleNotesOf(page, true)["Oud papier en karton"] ?? []), "PAPER")
    // A dated block that sends residents somewhere with their paper is a drop-off, never a bin (Elburg).
    const bring = "Breng oud papier en karton op de aangegeven datum naar het Testplein waar een container van de Testvereniging staat."
    assert.strictEqual(oracleKey("Oud papier en karton", oracleNotesOf(block(bring, "\n 5\n") + block(atContainer, "\n"), true)["Oud papier en karton"] ?? []), "Oud papier en karton")
    assert.strictEqual(oracleKey("Chemisch afval", ["Breng het chemisch afval op de aangegeven datum bij de inzamelauto op de milieustraat."]), "MOBILE_DROP_OFF")
    // A note that also puts the bin out keeps it a bin; a time inside the sentence does not end it.
    assert.strictEqual(oracleKey("Oud papier en karton", ["Zet de papiercontainer op de aangegeven datum voor 7.30 uur aan de weg. Breng grote dozen naar de milieustraat."]), "PAPER")
    assert.strictEqual(oracleKey("Oud papier en karton", ["Breng oud papier en karton op de aangegeven datum voor 9.00 uur naar het Testplein."]), "Oud papier en karton")
    // The desktop table's cells hold a span: a day there counts too.
    assert.deepStrictEqual(oracleNotesOf(block(atContainer, "<span>12</span>"), true)["Oud papier en karton"], [atContainer])
    // A title with no dated block is absent.
    assert.strictEqual(oracleNotesOf(block(atContainer, ""), true)["Oud papier en karton"], undefined)
  })
})

describe("the oracle after Omrin refused (offline)", () => {
  /** A client that counts every request and answers each with `answer` (the n-th request is `n`, from 1). */
  const counting = (answer: (n: number) => Response) => {
    const asked = { n: 0 }
    const client = HttpClient.make((request) =>
      Effect.sync(() => {
        asked.n += 1
        return HttpClientResponse.fromWeb(request, answer(asked.n))
      })
    )
    return { asked, layer: Layer.succeed(HttpClient.HttpClient, client) }
  }
  const input = { postCode: "0000ZZ", houseNumber: 1, houseLetter: "", addition: "" }

  const tab = (year: number) => `<label for="tab0">${year}</label>`
  const link = (year: number) =>
    `<a href="/api/CalendarPdf?zipCode=0000%20ZZ&amp;houseNumber=1&amp;year=${year}">PDF</a>`
  const current = tab(2027) + link(2027)
  const read = (html: string, today = "2027-01-01", first = 200, second = 400, empty = false) =>
    Effect.gen(function*() {
      const client = counting((n) => {
        if (n <= 2) {
          const status = n === 1 ? first : second
          if (status !== 200) return new Response(null, { status })
          const text = empty ? "BT ET" : "BT /F2 9 Tf (Restafval) Tj 242 0 Td (20) Tj ET"
          const pdf = Buffer.concat([Buffer.from("stream\n"), deflateSync(text), Buffer.from("\nendstream")])
          return new Response(pdf, { headers: { "content-type": "application/pdf" } })
        }
        if (n === 3) return new Response('<input name="__RequestVerificationToken" value="t"><input name="ufprt" value="u">')
        if (n === 4) return new Response(null, { status: 302 })
        return new Response(html)
      })
      const fiber = yield* pdfDays(input, today).pipe(Effect.provide(client.layer), Effect.result, Effect.forkChild)
      yield* TestClock.adjust("3 seconds")
      const result = yield* Fiber.join(fiber)
      assert.isAtMost(client.asked.n, 5)
      return result
    })

  it.effect("compares the current PDF before Omrin publishes next year", () =>
    Effect.gen(function*() {
      const result = yield* read(current)
      if (Result.isFailure(result)) return assert.fail(result.failure.what)
      assert.isTrue(result.success.known)
      assert.deepStrictEqual(result.success.days, ["2027-01-20|GREY"])
    }))

  it.effect("checks the page even for an empty current PDF and preserves two-year results", () =>
    Effect.gen(function*() {
      const empty = yield* read(current, undefined, 200, 400, true)
      if (Result.isFailure(empty)) return assert.fail(empty.failure.what)
      assert.isTrue(empty.success.known)
      assert.deepStrictEqual(empty.success.days, [])
      assert.isTrue(Result.isFailure(yield* read(current + tab(2028), undefined, 200, 400, true)))
      const both = yield* read(current + tab(2028) + link(2028), undefined, 200, 200)
      if (Result.isFailure(both)) return assert.fail(both.failure.what)
      assert.deepStrictEqual(both.success.days, ["2027-01-20|GREY", "2028-01-20|GREY"])
      const neither = yield* read("", undefined, 400, 400)
      if (Result.isFailure(neither)) return assert.fail(neither.failure.what)
      assert.isFalse(neither.success.known)
    }))

  it.effect("keeps advertised years, December and other PDF errors strict", () =>
    Effect.gen(function*() {
      for (const html of [current + tab(2028), current + link(2028), link(2027), tab(2027)]) {
        assert.isTrue(Result.isFailure(yield* read(html)))
      }
      assert.isTrue(Result.isFailure(yield* read(current, "2027-12-01")))
      assert.isTrue(Result.isFailure(yield* read(current, undefined, 400, 200)))
      assert.isTrue(Result.isFailure(yield* read(current, undefined, 200, 500)))
    }))

  it.effect("the oracle's form and result page name a status other than 200, so a 403 sets the latch", () =>
    Effect.gen(function*() {
      const form = counting(() => new Response("blocked", { status: 403 }))
      const onForm = yield* Effect.flip(oraclePage(input).pipe(Effect.provide(form.layer)))
      assert.strictEqual(onForm.what, "page form HTTP 403")
      const tokens = '<input name="__RequestVerificationToken" value="t"><input name="ufprt" value="u">'
      const result = counting((n) =>
        n === 1
          ? new Response(tokens, { status: 200 })
          : n === 2
          ? new Response(null, { status: 302, headers: { location: `${FORM}?step=1` } })
          : new Response("blocked", { status: 429 })
      )
      const onResult = yield* Effect.flip(oraclePage(input).pipe(Effect.provide(result.layer)))
      assert.strictEqual(onResult.what, "page result HTTP 429")
      assert.strictEqual(result.asked.n, 3)
      assert.isTrue(LiveRefusal.isRefusal(`failed:oracle ${onForm.what}`))
      assert.isTrue(LiveRefusal.isRefusal(`failed:oracle ${onResult.what}`))
    }))
})
