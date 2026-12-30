/**
 * The Amsterdam live test's classifier, apart so its stop can be tested offline (`hostLatch.test.ts`): the raw
 * client, the oracle (a second, separate reading of the raw rows), one home's outcome and a stratum's sample, each
 * through the file's stop (`hostStop`). Fixed words and counts only.
 */
import { Address, Calendar, CollectorUnavailable, PickupType, PlainDate, Testing as CoreTesting } from "@kliko/core"
import { LiveOutcome, LiveRefusal, LiveSample } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientError from "effect/http/HttpClientError"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import { Amsterdam, Rule } from "../src/index.ts"
import * as TreeNotice from "./treeNotice.ts"

export const TABLE = "https://api.data.amsterdam.nl/v1/afvalwijzer/afvalwijzer/"

/** The raw client: Amsterdam's own headers, the key when there is one, nothing of the SDK. */
export const raw = Effect.map(Effect.service(HttpClient.HttpClient), (client) => {
  const key = (process.env["AMSTERDAM_API_KEY"] ?? "").trim()
  return client.pipe(
    HttpClient.filterStatusOk,
    HttpClient.mapRequest(HttpClientRequest.setHeader("Accept", "application/hal+json")),
    HttpClient.mapRequest((request) => key === "" ? request : HttpClientRequest.setHeader(request, "X-Api-Key", key)),
    // Request URLs here hold addresses: never traced.
    HttpClient.transform((effect) => Effect.provideService(effect, HttpClient.TracerDisabledWhen, () => true))
  )
})

type DrawMiss = "zeroMatches" | "missingCount" | "emptyPage" | "unusableRow" | "decode" | "httpClient" | "httpServer" | "http" | "transport"
type RecordMiss = (reason: DrawMiss) => void

const exhausted = (error: unknown): DrawMiss => {
  if (!HttpClientError.isHttpClientError(error)) return "decode"
  if (error.reason._tag === "StatusCodeError") {
    const status = error.reason.response.status
    if (status >= 400 && status < 500) return "httpClient"
    if (status >= 500 && status < 600) return "httpServer"
    return "http"
  }
  return error.response === undefined ? "transport" : "decode"
}

/** A row of Amsterdam's own table as a sampled address (its empty fields are null). */
const toSampled = (doc: { postcode?: string | null; huisnummer?: number | null; huisletter?: string | null; huisnummertoevoeging?: string | null }) =>
  doc.postcode == null || doc.huisnummer == null
    ? Option.none<LiveSample.Sampled>()
    : Option.some({
      input: { postCode: doc.postcode, houseNumber: doc.huisnummer, houseLetter: doc.huisletter ?? "", addition: doc.huisnummertoevoeging ?? "" },
      hasSuffix: (doc.huisletter ?? "") !== "" || (doc.huisnummertoevoeging ?? "") !== ""
    })

const AddressPage = Schema.Struct({
  _embedded: Schema.Struct({
    afvalwijzer: Schema.Array(Schema.Struct({
      postcode: Schema.NullOr(Schema.String),
      huisnummer: Schema.NullOr(Schema.Number),
      huisletter: Schema.NullOr(Schema.String),
      huisnummertoevoeging: Schema.NullOr(Schema.String)
    }))
  }),
  page: Schema.Struct({ totalElements: Schema.optionalKey(Schema.Number) })
})

/**
 * One random address from Amsterdam's own table, among the rows that match
 * `filter`: how the rarer rules get sampled at all. Amsterdam refuses pages
 * past 100, so the page size is set to reach (most of) the matches.
 */
const fromTable = (filter: Record<string, string>, record: RecordMiss) =>
  Effect.gen(function*() {
    const miss = (reason: DrawMiss) => {
      record(reason)
      return Option.none<LiveSample.Sampled>()
    }
    const client = yield* raw
    const read = (params: Record<string, string>) =>
      Effect.flatMap(client.get(TABLE, { urlParams: { ...filter, _fields: "postcode,huisnummer,huisletter,huisnummertoevoeging", ...params } }), HttpClientResponse.schemaBodyJson(AddressPage))
    const total = (yield* read({ _pageSize: "1", _count: "true" })).page.totalElements
    if (total === undefined) return miss("missingCount")
    if (total === 0) return miss("zeroMatches")
    const size = Math.min(1000, Math.ceil(total / 100))
    // Each filter has its own sequence of draws, so strata never move one another's homes.
    const key = `amsterdam|${Object.entries(filter).map(([k, v]) => `${k}=${v}`).join("&")}`
    const page = yield* LiveSample.draws.nextInt(`${key}|page`, 1, Math.min(100, Math.ceil(total / size)) + 1)
    const rows = (yield* read({ _pageSize: String(size), page: String(page) }))._embedded.afvalwijzer
    if (rows.length === 0) return miss("emptyPage")
    const row = rows[yield* LiveSample.draws.nextInt(`${key}|row`, 0, rows.length)]
    return row === undefined ? miss("unusableRow") : Option.orElse(toSampled(row), () => miss("unusableRow"))
  })

/** Amsterdam's status when it refused a table draw (403, 429): our rule stops there too, never drawing around it. */
const tableRefusal = (error: unknown): number | undefined =>
  HttpClientError.isHttpClientError(error) && error.response !== undefined && LiveSample.REFUSED_STATUSES.includes(error.response.status)
    ? error.response.status
    : undefined

/** Amsterdam refused a table draw: its status alone. Every later table draw in this file fails with it, unasked. */
class TableRefused extends Schema.TaggedError<TableRefused>()("TableRefused", { status: Schema.Number }) {}

export const makeTableSample = () => {
  /** The first status Amsterdam refused a table draw with, in this test file: the remaining table strata ask nothing. */
  const tableRefused: Ref.Ref<Option.Option<number>> = Effect.runSync(Ref.make(Option.none<number>()))

  /**
   * `samples` addresses from Amsterdam's own table, one draw at a time: a failed draw is tried twice more, an empty one
   * (no row, or a row without a postcode or number) is skipped. A refusal (403, 429) ends the sample at once and fails
   * it, and every table stratum after it fails at once with the same status (`tableRefused`).
   */
  return (filter: Record<string, string>) => (samples: number, record: RecordMiss) =>
    Effect.map(
      Effect.forEach(Arr.makeBy(samples, () => fromTable(filter, record)), (one) =>
        Effect.flatMap(Ref.get(tableRefused), Option.match({
          onSome: (status) => Effect.fail(new TableRefused({ status })),
          onNone: () =>
            one.pipe(
              Effect.retry({ times: 2, while: (error) => tableRefusal(error) === undefined }),
              Effect.catchIf((error) => tableRefusal(error) === undefined, (error) => {
                record(exhausted(error))
                return Effect.succeed(Option.none<LiveSample.Sampled>())
              }),
              Effect.mapError((error) => new TableRefused({ status: tableRefusal(error) ?? 0 })),
              Effect.tapError((refused) => Ref.set(tableRefused, Option.some(refused.status)))
            )
        }))),
      Arr.getSomes
    )
}

export interface Stratum {
  readonly name: string
  /** The stratum's sample of `samples` addresses. */
  readonly sample: (samples: number, record: RecordMiss) => Effect.Effect<ReadonlyArray<LiveSample.Sampled>, unknown, HttpClient.HttpClient>
  /** Samples relative to KLIKO_LIVE_SAMPLES. */
  readonly weight: number
}

// -- The oracle ---------------------------------------------------------------

const RawRow = Schema.Struct({
  bagNummeraanduidingId: Schema.NullOr(Schema.String),
  gebruiksdoelWoonfunctie: Schema.NullOr(Schema.Boolean),
  afvalwijzerFractieCode: Schema.NullOr(Schema.String),
  afvalwijzerBasisroutetypeCode: Schema.NullOr(Schema.String),
  afvalwijzerRoutenaam: Schema.NullOr(Schema.String),
  afvalwijzerPerXWeken: Schema.NullOr(Schema.String),
  afvalwijzerAfvalkalenderFrequentie: Schema.NullOr(Schema.String),
  afvalwijzerOphaaldagen2: Schema.NullOr(Schema.String),
  afvalwijzerBuitenzettenVanafTot: Schema.NullOr(Schema.String),
  afvalwijzerAfvalkalenderMelding: Schema.NullOr(Schema.String),
  /** A dated notice's window, `2026-12-16T00:00:00`. */
  afvalwijzerAfvalkalenderVan: Schema.NullOr(Schema.String),
  afvalwijzerAfvalkalenderTot: Schema.NullOr(Schema.String),
  /** Amsterdam's own app takes the four-weekly dates from here ("Vrijdag, 23-1 / 20-2 / …"). */
  afvalwijzerAfvalkalenderOpmerking: Schema.NullOr(Schema.String)
})
type RawRow = typeof RawRow.Type
const RawPage = Schema.Struct({ _embedded: Schema.Struct({ afvalwijzer: Schema.Array(RawRow) }) })

/** Every row Amsterdam has for exactly this address (letter and addition included, a missing one as missing). */
const rawRows = (input: Address.AddressInput) =>
  Effect.gen(function*() {
    const client = yield* raw
    const letter = String(input.houseLetter ?? "")
    const addition = String(input.addition ?? "")
    const params: Record<string, string> = {
      postcode: input.postCode.replace(/\s/g, "").toUpperCase(),
      huisnummer: String(input.houseNumber),
      ...(letter === "" ? { "huisletter[isnull]": "true" } : { huisletter: letter.toUpperCase() }),
      ...(addition === "" ? { "huisnummertoevoeging[isnull]": "true" } : { huisnummertoevoeging: addition.toUpperCase() }),
      _pageSize: "100",
      _fields: Object.keys(RawRow.fields).join(",")
    }
    // `raw` fails a 403 or 429, so the oracle's request is worded as the host's latch and the nightly summary read
    // (`LiveOutcome.oracle`: `refused: oracle: HTTP 403`, `timeout`, `network`), within 30 s.
    return (yield* LiveOutcome.oracle(Effect.flatMap(client.get(TABLE, { urlParams: params }), HttpClientResponse.schemaBodyJson(RawPage))))._embedded.afvalwijzer
  })

const DAY = 86_400_000
const toMs = (date: string) => Date.parse(`${date}T00:00:00Z`)
const fromMs = (ms: number) => new Date(ms).toISOString().slice(0, 10)
const isoWeekday = (ms: number) => ((new Date(ms).getUTCDay() + 6) % 7) + 1

/** ISO week and week-year, the textbook way: the week holding this week's Thursday. */
const isoWeek = (ms: number) => {
  const thursday = ms + (4 - isoWeekday(ms)) * DAY
  const year = new Date(thursday).getUTCFullYear()
  return { year, week: Math.floor((thursday - Date.UTC(year, 0, 1)) / (7 * DAY)) + 1 }
}
/** The Sunday ending an ISO week-year. */
const isoYearEnd = (year: number) => {
  const jan4 = Date.UTC(year + 1, 0, 4)
  return fromMs(jan4 - isoWeekday(jan4) * DAY)
}

const DAYS: Record<string, number> = { maandag: 1, dinsdag: 2, woensdag: 3, donderdag: 4, vrijdag: 5, zaterdag: 6, zondag: 7 }
const MONTHS: Record<string, number> = { januari: 1, februari: 2, maart: 3, april: 4, mei: 5, juni: 6, juli: 7, augustus: 8, september: 9, oktober: 10, november: 11, december: 12 }
const text = (value: string | null) => (value ?? "").replace(/\s+/g, " ").trim()

/**
 * The ISO week-years whose even/odd numbering the oracle accepts, read as the
 * ISO week number's parity, as Amsterdam's own app does: from 2026, through
 * the restart after 2026's week 53, up to 2032. 2033 follows the next 53-week
 * year and needs a new decision (a `turns` entry in the registry) first.
 */
const PARITY_YEARS: ReadonlyArray<number> = [2026, 2027, 2028, 2029, 2030, 2031, 2032]

type Oracle =
  | { readonly kind: "none" }
  | { readonly kind: "undatable" }
  | {
    readonly kind: "dated"
    readonly type: string
    readonly from: "EveningBefore" | "SameDay"
    readonly horizon: string | null
    readonly collects: (ms: number) => boolean
  }

/** Reads one row the oracle's own way. Anything it does not plainly understand is undatable. */
const oracle = (row: RawRow, today: string): Oracle => {
  const fraction = text(row.afvalwijzerFractieCode)
  const route = text(row.afvalwijzerBasisroutetypeCode)
  if (route === "" || ["BIJREST", "OGRSTAT", "GROFAFSPR", "THUISAFSPR"].includes(route)) return { kind: "none" }
  // Only the days Amsterdam's apps show (Ophaaldagen2): none listed, no collection to show, whatever the route.
  if (text(row.afvalwijzerOphaaldagen2) === "") return { kind: "none" }
  const type = route === "GROFVAST" && fraction === "GA"
    ? "grof afval"
    : ["ROLCONTAIN", "ZAKKENRT", "ZAKWITROOD", "ZAKKENROOD", "ZAKKENRT24"].includes(route) && fraction === "Rest"
    ? "GREY"
    : route === "ROLCONTAIN" && fraction === "GFT"
    ? "GREEN"
    : (route === "ROLCONTAIN" || route === "PKPAKKET") && fraction === "Papier"
    ? "PAPER"
    : null
  if (type === null) return { kind: "undatable" }
  // A notice whose window ended before today no longer makes the row undatable (the owner's decision of
  // 19 December 2026); a sentence read below still skips its (past) days. A start written another way, or
  // after the end, keeps the notice (undatable below).
  const lastDay = text(row.afvalwijzerAfvalkalenderTot).match(/^(\d{4}-\d{2}-\d{2})T00:00:00$/)?.[1]
  const firstDay = text(row.afvalwijzerAfvalkalenderVan).match(/^(\d{4}-\d{2}-\d{2})T00:00:00$/)?.[1]
  const gone = lastDay !== undefined && lastDay < today &&
    (text(row.afvalwijzerAfvalkalenderVan) === "" || (firstDay !== undefined && firstDay <= lastDay))
  const notice = text(row.afvalwijzerAfvalkalenderMelding)
  const windowFrom = text(row.afvalwijzerAfvalkalenderVan)
  const windowTo = text(row.afvalwijzerAfvalkalenderTot)
  // A dated notice: read only these sentences, each on its own route types: "Op <days> halen we geen
  // afvalzakken op." (bag routes), "… halen we geen grof afval op. Zet uw grof afval op de eerstvolgende
  // ophaaldag weer buiten." (grof afval), "… legen we geen rolcontainers." (rolcontainers). The days are
  // named in Dutch ("25 en 26 december en 1 januari"), each skipped where it falls in the row's own window.
  const noCollection = (["ZAKKENRT", "ZAKWITROOD", "ZAKKENROOD", "ZAKKENRT24"].includes(route)
    ? notice.match(/^Op (.+) halen we geen afvalzakken op\.?$/)
    : null) ??
    (route === "GROFVAST" ? notice.match(/^Op (.+) halen we geen grof afval op\. Zet uw grof afval op de eerstvolgende ophaaldag weer buiten\.?$/) : null) ??
    (route === "ROLCONTAIN" ? notice.match(/^Op (.+) legen we geen rolcontainers\.?$/) : null)
  const named = (noCollection?.[1] ?? "").split(/ en | |, /).reduce<{ days: Array<string>; pending: Array<number> } | null>(
    (acc, word) => {
      if (acc === null) return null
      if (/^\d{1,2}$/.test(word)) return { days: acc.days, pending: [...acc.pending, Number(word)] }
      const month = MONTHS[word.toLowerCase()]
      if (month === undefined || acc.pending.length === 0) return null
      return { days: [...acc.days, ...acc.pending.map((day) => `${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`)], pending: [] }
    },
    { days: [], pending: [] }
  )
  const windowDay = (value: string) => value.match(/^(\d{4}-\d{2}-\d{2})T00:00:00$/)?.[1]
  const [skipFrom, skipTo] = [windowDay(windowFrom), windowDay(windowTo)]
  const noticeDays = windowFrom === "" && windowTo === "" ? [] : noCollection !== null && named !== null && named.pending.length === 0 &&
      skipFrom !== undefined && skipTo !== undefined
    ? named.days.flatMap((monthDay) =>
      [Number(skipFrom.slice(0, 4)), Number(skipTo.slice(0, 4))].filter((y, i, all) => all.indexOf(y) === i)
        .map((y) => `${y}-${monthDay}`).filter((date) => date >= skipFrom && date <= skipTo))
    : null
  const readable = noticeDays !== null && (noticeDays.length === 0 || noticeDays.length === (named?.days.length ?? -1))
  if (!gone && !readable) return { kind: "undatable" }
  const skipDays = readable ? noticeDays : []
  if (!gone && skipDays.length === 0 && notice !== "" && notice !== "Gebruik 1 rolcontainer voor restafval.") return { kind: "undatable" }
  const putOut = text(row.afvalwijzerBuitenzettenVanafTot).toLowerCase()
  const days = text(row.afvalwijzerOphaaldagen2).toLowerCase().split(/[\s,]+/).filter((d) => d !== "").map((d) => DAYS[d])
  if (days.length === 0 || days.some((d) => d === undefined)) return { kind: "undatable" }
  // Same day: "Tussen 06.00 en 07.30". Evening before: it starts on the day before each collection day.
  const firstWord = putOut.match(/^\p{L}+/u)?.[0] ?? ""
  const from = /^tussen/.test(putOut) ? "SameDay" as const : DAYS[firstWord] !== undefined && days.some((d) => ((d ?? 0) + 5) % 7 + 1 === DAYS[firstWord]) ? "EveningBefore" as const : null
  if (from === null) return { kind: "undatable" }
  const onDay = (ms: number) => days.includes(isoWeekday(ms))
  const holiday = (ms: number) =>
    (type === "grof afval" && ["12-25", "12-26", "01-01"].includes(fromMs(ms).slice(5))) || skipDays.includes(fromMs(ms))
  const year = Number(today.slice(0, 4))
  const interval = text(row.afvalwijzerPerXWeken)
  const frequency = text(row.afvalwijzerAfvalkalenderFrequentie).toLowerCase().replace(/\.$/, "")
  const dated = (horizon: string | null, rule: (ms: number) => boolean): Oracle =>
    ({ kind: "dated", type, from, horizon, collects: (ms) => onDay(ms) && !holiday(ms) && rule(ms) })
  if (interval === "1" && frequency === "") return dated(`${year + 1}-12-31`, () => true)
  const parity = frequency.match(/^(?:op de )?(even|oneven) (?:week|weken)$/)
  if (interval === "1" && parity !== null) {
    // Known for this ISO week-year and up to two after it, as far as the numbering is decided.
    const thisYear = isoWeek(toMs(today)).year
    const ahead = [thisYear + 2, thisYear + 1, thisYear].find((y) => PARITY_YEARS.includes(y))
    return dated(PARITY_YEARS.includes(thisYear) && ahead !== undefined ? isoYearEnd(ahead) : null, (ms) => {
      const { week, year: weekYear } = isoWeek(ms)
      return PARITY_YEARS.includes(weekYear) && week % 2 === (parity[1] === "even" ? 0 : 1)
    })
  }
  const nth = frequency.match(/^([1-4])e van de maand$/)
  if (interval === "1" && nth !== null) {
    return dated(`${year + 1}-12-31`, (ms) => Math.ceil(Number(fromMs(ms).slice(8)) / 7) === Number(nth[1]))
  }
  if (interval === "1" && frequency === "om de 4 weken") {
    const start = text(row.afvalwijzerRoutenaam).toLowerCase().match(/vanaf_(\d{1,2})([a-z]+)_(\d{4})/)
    const month = start === null ? undefined : MONTHS[start[2] ?? ""]
    if (start === null || month === undefined) return { kind: "undatable" }
    const anchor = Date.UTC(Number(start[3]), month - 1, Number(start[1]))
    if (new Date(anchor).getUTCDate() !== Number(start[1]) || !days.includes(isoWeekday(anchor))) return { kind: "undatable" }
    const cycle = (ms: number) => Math.round((ms - anchor) / DAY) % 28 === 0
    // The dates Amsterdam's app shows (its note) must all be on the cycle; if not, the start date in
    // the route name no longer tells the truth, and nothing should be dated.
    // The note has no year: it passes if, in last, this or next year, every date in it is on the cycle.
    const notes = text(row.afvalwijzerAfvalkalenderOpmerking).match(/\d{1,2}-\d{1,2}/g) ?? []
    const inYear = (y: number) => notes.map((dm) => {
      const [day = "0", month = "0"] = dm.split("-")
      return Date.UTC(y, Number(month) - 1, Number(day))
    })
    if (notes.length > 0 && ![year - 1, year, year + 1].some((y) => inYear(y).every(cycle))) return { kind: "undatable" }
    return dated(`${year + 1}-12-31`, cycle)
  }
  // A list may state its year first, as from 24 December 2026: "Data 2027 : 1-1 / 29-1 / …".
  const [, statedYear, body] = frequency.match(/^data (\d{4}) : (.*)$/) ?? [undefined, undefined, frequency]
  const pairs = (body ?? "").split("/").map((p) => p.trim().match(/^(\d{1,2})-(\d{1,2})$/))
  if (interval === "4" && pairs.every((p) => p !== null)) {
    // The list's year: the one it states, else the one (this or next) in which every date is real and falls on
    // the collection day. A stated year must be this or next, and the dates must hold in it.
    const fits = (y: number) => {
      const all = pairs.map((p) => Date.UTC(y, Number(p?.[2]) - 1, Number(p?.[1])))
      return pairs.every((p, i) => new Date(all[i] ?? NaN).getUTCMonth() === Number(p?.[2]) - 1 && days.includes(isoWeekday(all[i] ?? NaN))) &&
        all.every((ms, i) => i === 0 || ms > (all[i - 1] ?? Infinity))
    }
    const candidates = statedYear === undefined ? [year, year + 1] : [Number(statedYear)].filter((y) => y === year || y === year + 1)
    const fitting = candidates.filter(fits)
    if (fitting.length !== 1) return { kind: "undatable" }
    const listYear = fitting[0] ?? 0
    // Before its year starts the list says nothing about the bin's last days of this year: dated only when the
    // row's own notice skips every collection weekday left this year (or none is left), else undatable.
    if (listYear > year) {
      const left: Array<number> = []
      for (let ms = toMs(today); ms <= Date.UTC(year, 11, 31); ms += DAY) if (onDay(ms)) left.push(ms)
      if (!left.every((ms) => skipDays.includes(fromMs(ms)))) return { kind: "undatable" }
    }
    const listed = pairs.map((p) => fromMs(Date.UTC(listYear, Number(p?.[2]) - 1, Number(p?.[1]))))
    return dated(`${listYear}-12-31`, (ms) => listed.includes(fromMs(ms)))
  }
  return { kind: "undatable" }
}

/** The days the oracle expects, as `date type moment`, clipped (like any calendar) to the nearest horizon. */
const expectedDays = (rows: ReadonlyArray<RawRow>, today: string, to: string) => {
  const readings = rows.map((row) => oracle(row, today))
  // A schedule whose days are not known from today on is left out; the rest are cut at the earliest limit.
  const dated = readings.flatMap((r) => (r.kind === "dated" && r.horizon !== null ? [r] : []))
  const end = [to, ...dated.flatMap((r) => (r.horizon === null ? [] : [r.horizon]))].sort()[0]
  const days: Array<string> = []
  if (end !== undefined) {
    for (let ms = toMs(today); ms <= toMs(end); ms += DAY) {
      for (const r of dated) if (r.collects(ms)) days.push(`${fromMs(ms)} ${r.type} ${r.from}`)
    }
  }
  // Which shapes the oracle refused, by waste type, route type and interval: never row text.
  const undatable = rows.flatMap((row, i) =>
    readings[i]?.kind === "undatable" ? [`${text(row.afvalwijzerFractieCode)}/${text(row.afvalwijzerBasisroutetypeCode)}/${text(row.afvalwijzerPerXWeken)}`] : [])
  return { days, dated: dated.length, undatable }
}

// -- Classifying one address ----------------------------------------------------

export type Outcome =
  | "dated" // found, with collections at the door
  | "atContainers" // found, everything goes to containers or on request
  | "notResidential" // Amsterdam lists it, but not as a home: not found, as it should be
  | "notInTable" // PDOK knows it, Amsterdam's table does not
  | "elsewhere" // resolved at another collector
  | "missedPlain" // a home Amsterdam lists, not found
  | "missedSuffix" // the same, with a letter or addition
  | "conflictingListings" // listed twice as a home, with different rules: Kliko refuses, as it should
  | `failed:${string}`

export interface Tally {
  readonly fidelity: Array<string>
  readonly reasons: Array<string>
  readonly undatable: Array<string>
  /** The types whose days differ, as `type: n missing, n extra`. */
  readonly differentTypes: Array<string>
  /** Bare numbers that resolved to the one home with a letter or addition there. */
  readonly otherUnit: Array<number>
  /** Per home compared, its rows with the recorded Christmas-tree notice (`treeNotice.ts`), counted with Kliko's reasons. */
  readonly treeNotices: Array<number>
}

const classify = (sampled: LiveSample.Sampled, tally: Tally) =>
  Effect.gen(function*() {
    const today = yield* PlainDate.today()
    const calendar = yield* Calendar.Calendar
    // "Which unit?" is right only when the unit asked for is not a home itself (a bare number
    // whose ground floor is a shop, with several homes above): it is checked like "not found".
    const found = yield* calendar.resolve(sampled.input).pipe(
      Effect.map(Option.some),
      Effect.catchTags({
        AddressNotFound: () => Effect.succeed(Option.none()),
        AmbiguousAddress: () => Effect.succeed(Option.none())
      })
    )
    if (Option.isNone(found)) {
      const rows = yield* rawRows(sampled.input)
      if (rows.length === 0) return "notInTable" satisfies Outcome
      if (rows.every((r) => r.gebruiksdoelWoonfunctie === false)) return "notResidential" satisfies Outcome
      // The unit asked for is a home Amsterdam lists, and Kliko did not answer for it.
      return (sampled.hasSuffix ? "missedSuffix" : "missedPlain") satisfies Outcome
    }
    const at = found.value
    if (at.collector.id !== "amsterdam") return "elsewhere" satisfies Outcome
    // The unit Kliko answered for, by Amsterdam's own letter and addition (its id). A bare number
    // whose only home has an addition resolves to that home, so this can differ from what was asked.
    const [postCode = "", houseNumber = "", houseLetter = "", addition = ""] = at.address.id.split(":")
    if (!sampled.hasSuffix && (houseLetter !== "" || addition !== "")) tally.otherUnit.push(1)
    const rows = yield* rawRows({ postCode, houseNumber, houseLetter, addition })
    const homes = rows.filter((r) => r.gebruiksdoelWoonfunctie !== false)
    if (homes.length === 0) return "failed:found a unit that is not a home" satisfies Outcome
    const to = PlainDate.addDays(today, 400)
    // Two home listings (BAG ids) of one address with different rules: no way to know which is meant.
    const ruleOf = ({ bagNummeraanduidingId: _id, gebruiksdoelWoonfunctie: _home, ...rule }: RawRow) => JSON.stringify(rule)
    const listings = Object.values(Arr.groupBy(homes, (r) => String(r.bagNummeraanduidingId)))
    if (Arr.dedupe(listings.map((l) => l.map(ruleOf).sort().join("\n"))).length > 1) {
      const refused = yield* calendar.pickups(at, { from: today, to }).pipe(Effect.match({ onFailure: () => true, onSuccess: () => false }))
      return refused ? "conflictingListings" satisfies Outcome : "failed:answered for two home listings that disagree" satisfies Outcome
    }
    const pickups = yield* calendar.pickups(at, { from: today, to })
    const shown = Arr.sort(Arr.map(pickups, (p) => `${p.date} ${PickupType.key(p.type)} ${p.putOut?.from ?? "none"}`), Order.String)
    const expected = expectedDays(homes, today, to)
    tally.fidelity.push(CoreTesting.compareDays(expected.days, shown))
    tally.undatable.push(...expected.undatable)
    const typeOf = (day: string) => day.split(" ").slice(1, -1).join(" ")
    for (const type of Arr.dedupe([...expected.days, ...shown].map(typeOf))) {
      const verdict = CoreTesting.compareDays(expected.days.filter((d) => typeOf(d) === type), shown.filter((d) => typeOf(d) === type))
      if (verdict !== "same") tally.differentTypes.push(`${type}: ${verdict.replace("differs:", "")}`)
    }
    // Kliko's own reasons for each schedule it would not date: fixed wording, never row content.
    const readings = yield* (yield* Amsterdam).readings(at.address.id)
    tally.reasons.push(...Arr.flatMap(readings, (r) => (Rule.Reading.$is("Unresolved")(r) ? [r.reason] : [])))
    // One listing's rows, as Kliko reads one (listings that disagree were refused above).
    tally.treeNotices.push((listings[0] ?? []).filter(TreeNotice.isTreeNotice).length)
    return (expected.dated > 0 ? "dated" : "atContainers") satisfies Outcome
  }).pipe(
    Effect.catch((error): Effect.Effect<Outcome> => {
      if (error instanceof LiveOutcome.OracleFailure) return Effect.succeed(error.outcome satisfies Outcome)
      // Our own fixed wording or an error tag, never response content: safe to count.
      const detail = typeof error === "object" && error !== null && "_tag" in error
        ? (error instanceof CollectorUnavailable ? LiveOutcome.describe(error) : String(error._tag))
        : "error"
      return Effect.succeed(`failed:${detail}` satisfies Outcome)
    })
  )

const count = (outcomes: ReadonlyArray<Outcome>, outcome: Outcome) => outcomes.filter((o) => o === outcome).length

/**
 * One stop for the whole file, two ways. The host's latch (`LiveRefusal`): the SDK, the oracle and the raw requests
 * ask one host, api.data.amsterdam.nl; its first 403 or 429, or three homes in a row it could not be reached for, and
 * nothing more is asked. And Amsterdam's key: the SDK reads every 401 or 403 (and Amsterdam's own "invalid API key")
 * as `ApiKeyRefused`, `<operation>: API key refused` or `API key required`, without a status, so the latch never sees
 * it. Every request carries the same key, so after the first such answer nothing more is asked either: every later
 * home answers {@link KEY_STOPPED}, which the nightly summary files with the key ("API key": renew it), never as a
 * block of Kliko's client.
 */
export const KEY_STOPPED = "failed:refused: Amsterdam refused the API key earlier in this run, so nothing more is asked" as const

/** The SDK's words for a refused or missing key (`Client.ts`'s `toUnavailable`). */
const isKeyRefusal = (outcome: string): boolean => /^failed:refused: [^;]*\bAPI key (refused|required)$/.test(outcome.replace(/; issue: .*$/s, ""))

export interface Stop {
  readonly latch: LiveRefusal.Latch
  /** Whether Amsterdam refused the key, or wanted one, in this run. */
  readonly keyRefused: () => boolean
  /** Whether nothing more is asked: the host stopped, or the key was refused. */
  readonly halted: () => boolean
  /** The outcome of a home not asked. */
  readonly stopped: () => `failed:${string}`
  /** One home, asked as `LiveRefusal`'s `ask` does, unless stopped; a refused key stops the rest. */
  readonly ask: <O extends string, R>(attempt: Effect.Effect<O, never, R>) => Effect.Effect<CoreTesting.Retried<O | `failed:${string}`>, never, R>
  /** One lookup outside the samples, as `LiveRefusal`'s `guard` does, unless stopped. */
  readonly guard: <O extends string, R>(attempt: Effect.Effect<O, never, R>) => Effect.Effect<O | `failed:${string}`, never, R>
}

export const makeStop = (name: string): Stop => {
  const latch = LiveRefusal.makeLatch(name)
  const state = { keyRefused: false }
  // One lookup: its refused key is its own outcome on its second try too, as the latch keeps a refusal.
  const keyed = <O extends string, R>(attempt: Effect.Effect<O, never, R>) => {
    const own: { refusal?: O } = {}
    return Effect.suspend((): Effect.Effect<O | typeof KEY_STOPPED, never, R> =>
      own.refusal !== undefined
        ? Effect.succeed(own.refusal)
        : state.keyRefused
        ? Effect.succeed(KEY_STOPPED)
        : Effect.tap(attempt, (outcome) =>
          Effect.sync(() => {
            if (isKeyRefusal(outcome)) {
              state.keyRefused = true
              own.refusal = outcome
            }
          })))
  }
  const stopped = () => state.keyRefused ? KEY_STOPPED : latch.stopped()
  return {
    latch,
    keyRefused: () => state.keyRefused,
    halted: () => state.keyRefused || latch.halted(),
    stopped,
    ask: (attempt) =>
      Effect.suspend(() => state.keyRefused ? Effect.succeed({ outcome: KEY_STOPPED, flaky: Option.none() }) : latch.ask(keyed(attempt))),
    guard: (attempt) => Effect.suspend(() => state.keyRefused ? Effect.succeed(KEY_STOPPED) : latch.guard(keyed(attempt)))
  }
}

/** The live test's stop: one for the file. */
export const hostStop: Stop = makeStop("Amsterdam at api.data.amsterdam.nl")

/**
 * A stratum's sample, its homes two at a time, each through the stop. Once stopped, nothing is drawn (from PDOK or
 * Amsterdam's table) and every home wanted fails unasked.
 */
export const sample = (stratum: Stratum, samples: number, stop: Stop = hostStop) =>
  Effect.gen(function*() {
    const tally: Tally = { fidelity: [], reasons: [], undatable: [], differentTypes: [], otherUnit: [], treeNotices: [] }
    const unasked = stop.halted()
    const drawMisses: Partial<Record<DrawMiss, number>> = {}
    const sampled = unasked ? [] : yield* stratum.sample(samples, (reason) => {
      drawMisses[reason] = (drawMisses[reason] ?? 0) + 1
    })
    const retried = unasked
      ? Arr.makeBy(samples, (): CoreTesting.Retried<Outcome> => ({ outcome: stop.stopped(), flaky: Option.none() }))
      : yield* Effect.forEach(sampled, (s) => stop.ask(classify(s, tally)), { concurrency: 2 })
    const outcomes = CoreTesting.outcomesOf(retried)
    return {
      drawMisses,
      tried: outcomes.length,
      withSuffix: sampled.filter((s) => s.hasSuffix).length,
      dated: count(outcomes, "dated"),
      atContainers: count(outcomes, "atContainers"),
      notResidential: count(outcomes, "notResidential"),
      notInTable: count(outcomes, "notInTable"),
      elsewhere: count(outcomes, "elsewhere"),
      missedPlain: count(outcomes, "missedPlain"),
      missedSuffix: count(outcomes, "missedSuffix"),
      conflictingListings: count(outcomes, "conflictingListings"),
      failed: outcomes.filter((o) => o.startsWith("failed:")),
      flaky: CoreTesting.flakyOf(retried),
      sameDaysAsRules: tally.fidelity.filter((f) => f === "same").length,
      differentDays: tally.fidelity.filter((f) => f !== "same"),
      differentTypes: tally.differentTypes,
      resolvedToOnlyUnit: tally.otherUnit.length,
      undatableSchedules: tally.undatable.length,
      undatableShapes: Arr.dedupe(tally.undatable),
      unresolved: Object.fromEntries(Arr.map(Arr.dedupe(tally.reasons), (r) => [r, tally.reasons.filter((x) => x === r).length])),
      treeNotices: tally.treeNotices.reduce((a, b) => a + b, 0)
    }
  })

/**
 * One lookup outside the samples (the live test's own answers), through the stop: the error's tag, the host's failure
 * as `LiveOutcome.failed` words it (so a refusal, a refused key or an unreachable host counts there), or "found".
 * Once stopped it asks nothing and answers stopped. Never the address.
 */
export const ownAnswer = <E extends { readonly _tag: string }, R>(lookup: Effect.Effect<unknown, E, R>, stop: Stop = hostStop) =>
  stop.guard(lookup.pipe(
    Effect.map(() => "found"),
    Effect.catch((e) => Effect.succeed(e instanceof CollectorUnavailable ? LiveOutcome.failed(e) : e._tag))
  ))

/** The host had stopped before a check on it began: nothing was asked. Its outcome, in fixed words. */
export class HostStopped extends Schema.TaggedError<HostStopped>()("HostStopped", { outcome: Schema.String }) {}

/**
 * A check on the host outside the homes (the planned-runs watch, the weekly survey) through the stop: nothing is asked
 * once stopped (`HostStopped`), and its own 403 or 429 stops the host for the rest; its outcome is unchanged.
 */
export const watched = <A, E, R>(check: Effect.Effect<A, E, R>, stop: Stop = hostStop): Effect.Effect<A, E | HostStopped, R> =>
  Effect.suspend((): Effect.Effect<A, E | HostStopped, R> => stop.halted() ? Effect.fail(new HostStopped({ outcome: stop.stopped() })) : check).pipe(
    Effect.tapError((e) => {
      const status = HttpClientError.isHttpClientError(e) ? e.response?.status : undefined
      return status === 403 || status === 429 ? stop.latch.guard(Effect.succeed(`failed:refused: check: HTTP ${status}`)) : Effect.void
    })
  )
