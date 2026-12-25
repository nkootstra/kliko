/**
 * Contract test against Amsterdam's real data API: the proof behind the
 * registry, the canary for upstream drift, and two reminders. Skipped unless
 * `KLIKO_LIVE=1`.
 *
 * Amsterdam publishes rules ("Tuesday and Friday", "odd weeks", "2nd Monday
 * of the month"), not dates, so there is no calendar to compare with. The
 * oracle here is a second, separate reading of the raw rows: it fetches them
 * with nothing of the SDK, works out the days on its own, day by day, and
 * Kliko must show exactly those days, types and put-out moments. It shares
 * no code with `src/schemas/Rule.ts`; keep it that way.
 *
 * Addresses come at random from PDOK (all of Amsterdam, and Weesp apart) and
 * from Amsterdam's table itself, one stratum per kind of rule. They are held
 * in memory only: only counts are logged, and the reasons Kliko gave for not
 * dating a schedule (fixed wording of its own).
 *
 * Reminders, which fail the nightly check with "due" so it opens an issue:
 * - even/odd weeks: from five days before the last ISO week whose parity is
 *   known (now 3 January 2027, the end of week 53 of 2026), until the
 *   registry records how Amsterdam numbers the weeks after it;
 * - the API key: from 30 days before its expiry (read from the key's own
 *   `exp` claim; the key itself is never printed);
 * - a new table in Amsterdam's dataset: planned runs would be real dates to
 *   compare with (the empty `v2/planningen` was withdrawn in December 2026).
 *
 *   KLIKO_LIVE=1 bun run test
 *   KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=8 bun run test           # more addresses per stratum
 *   KLIKO_LIVE=1 KLIKO_LIVE_REPORT=/tmp/amsterdam.jsonl ...   # counts per stratum, one JSON line each
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Calendar, CollectorUnavailable, PickupType, PlainDate, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import { Pdok } from "@kliko/pdok"
import { LiveOutcome, LiveSample, PublicationWatch } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Clock from "effect/Clock"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientError from "effect/http/HttpClientError"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import { Amsterdam, Registry, Rule, toCollector } from "../src/index.ts"
import * as Reminders from "./reminders.ts"
import { AddressFields, RuleRow } from "../src/schemas/Wire.ts"
import * as Survey from "./survey.ts"
import * as TreeNotice from "./treeNotice.ts"

const LIVE = process.env["KLIKO_LIVE"] === "1"
/** The weekly checks (the whole-table survey, Amsterdam's app code): the nightly job sets this once a week. */
const WEEKLY = LIVE && process.env["KLIKO_LIVE_WEEKLY"] === "1"
const TABLE = "https://api.data.amsterdam.nl/v1/afvalwijzer/afvalwijzer/"
const http = FetchHttpClient.layer
const sdk = Amsterdam.layer.pipe(Layer.provide(http))

/** The full stack: PDOK routes, Amsterdam answers. */
const stack = Calendar.layer(Effect.map(Effect.service(Amsterdam), (api) => Arr.of(toCollector(Registry.registry, api)))).pipe(
  Layer.provide(ResponseCache.layerNone),
  Layer.provide(Pdok.layer().pipe(Layer.provide(http))),
  Layer.provideMerge(sdk),
  Layer.provideMerge(http)
)

/** The raw client: Amsterdam's own headers, the key when there is one, nothing of the SDK. */
const raw = Effect.map(Effect.service(HttpClient.HttpClient), (client) => {
  const key = (process.env["AMSTERDAM_API_KEY"] ?? "").trim()
  return client.pipe(
    HttpClient.filterStatusOk,
    HttpClient.mapRequest(HttpClientRequest.setHeader("Accept", "application/hal+json")),
    HttpClient.mapRequest((request) => key === "" ? request : HttpClientRequest.setHeader(request, "X-Api-Key", key)),
    // Request URLs here hold addresses: never traced.
    HttpClient.transform((effect) => Effect.provideService(effect, HttpClient.TracerDisabledWhen, () => true))
  )
})

// -- Sampling ---------------------------------------------------------------

/** A row of Amsterdam's own table as a sampled address (its empty fields are null). */
const toSampled = (doc: { postcode?: string | null; huisnummer?: number | null; huisletter?: string | null; huisnummertoevoeging?: string | null }) =>
  doc.postcode == null || doc.huisnummer == null
    ? Option.none<LiveSample.Sampled>()
    : Option.some({
      input: { postCode: doc.postcode, houseNumber: doc.huisnummer, houseLetter: doc.huisletter ?? "", addition: doc.huisnummertoevoeging ?? "" },
      hasSuffix: (doc.huisletter ?? "") !== "" || (doc.huisnummertoevoeging ?? "") !== ""
    })

/**
 * Random addresses from PDOK's register, in Amsterdam (`*:*`) or in one of its towns: the shared sampler, so a short
 * sample fails (`SampleShort`) and PDOK refusing a draw (403, 429) ends it at once, never drawn around.
 */
const fromPdok = (filter: string) => (samples: number) => LiveSample.randomAddresses({ code: "0363", filter }, samples)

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
const fromTable = (filter: Record<string, string>) =>
  Effect.gen(function*() {
    const client = yield* raw
    const read = (params: Record<string, string>) =>
      Effect.flatMap(client.get(TABLE, { urlParams: { ...filter, _fields: "postcode,huisnummer,huisletter,huisnummertoevoeging", ...params } }), HttpClientResponse.schemaBodyJson(AddressPage))
    const total = (yield* read({ _pageSize: "1", _count: "true" })).page.totalElements ?? 0
    if (total === 0) return Option.none<LiveSample.Sampled>()
    const size = Math.min(1000, Math.ceil(total / 100))
    // Each filter has its own sequence of draws, so strata never move one another's homes.
    const key = `amsterdam|${Object.entries(filter).map(([k, v]) => `${k}=${v}`).join("&")}`
    const page = yield* LiveSample.draws.nextInt(`${key}|page`, 1, Math.min(100, Math.ceil(total / size)) + 1)
    const rows = (yield* read({ _pageSize: String(size), page: String(page) }))._embedded.afvalwijzer
    if (rows.length === 0) return Option.none<LiveSample.Sampled>()
    const row = rows[yield* LiveSample.draws.nextInt(`${key}|row`, 0, rows.length)]
    return row === undefined ? Option.none<LiveSample.Sampled>() : toSampled(row)
  })

/** Amsterdam's status when it refused a table draw (403, 429): our rule stops there too, never drawing around it. */
const tableRefusal = (error: unknown): number | undefined =>
  HttpClientError.isHttpClientError(error) && error.response !== undefined && LiveSample.REFUSED_STATUSES.includes(error.response.status)
    ? error.response.status
    : undefined

/** Amsterdam refused a table draw: its status alone. Every later table draw in this file fails with it, unasked. */
class TableRefused extends Schema.TaggedError<TableRefused>()("TableRefused", { status: Schema.Number }) {}

/** The first status Amsterdam refused a table draw with, in this test file: the remaining table strata ask nothing. */
const tableRefused: Ref.Ref<Option.Option<number>> = Effect.runSync(Ref.make(Option.none<number>()))

/**
 * `samples` addresses from Amsterdam's own table, one draw at a time: a failed draw is tried twice more, an empty one
 * (no row, or a row without a postcode or number) is skipped. A refusal (403, 429) ends the sample at once and fails
 * it, and every table stratum after it fails at once with the same status (`tableRefused`).
 */
const tableSample = (draw: ReturnType<typeof fromTable>) => (samples: number) =>
  Effect.map(
    Effect.forEach(Arr.makeBy(samples, () => draw), (one) =>
      Effect.flatMap(Ref.get(tableRefused), Option.match({
        onSome: (status) => Effect.fail(new TableRefused({ status })),
        onNone: () =>
          one.pipe(
            Effect.retry({ times: 2, while: (error) => tableRefusal(error) === undefined }),
            Effect.catchIf((error) => tableRefusal(error) === undefined, () => Effect.succeed(Option.none<LiveSample.Sampled>())),
            Effect.mapError((error) => new TableRefused({ status: tableRefusal(error) ?? 0 })),
            Effect.tapError((refused) => Ref.set(tableRefused, Option.some(refused.status)))
          )
      }))),
    Arr.getSomes
  )

interface Stratum {
  readonly name: string
  /** The stratum's sample of `samples` addresses. */
  readonly sample: (samples: number) => Effect.Effect<ReadonlyArray<LiveSample.Sampled>, unknown, HttpClient.HttpClient>
  /** Samples relative to KLIKO_LIVE_SAMPLES. */
  readonly weight: number
}

const STRATA: ReadonlyArray<Stratum> = [
  { name: "Amsterdam, any address", sample: fromPdok("*:*"), weight: 3 },
  { name: "Weesp", sample: fromPdok("woonplaatsnaam:Weesp"), weight: 1 },
  { name: "bags", sample: tableSample(fromTable({ afvalwijzerBasisroutetypeCode: "ZAKKENRT" })), weight: 1 },
  { name: "centre bags", sample: tableSample(fromTable({ afvalwijzerBasisroutetypeCode: "ZAKWITROOD", gebruiksdoelWoonfunctie: "true" })), weight: 1 },
  { name: "bin or bag", sample: tableSample(fromTable({ afvalwijzerBasisroutetypeCode: "ZAKKENRT24", gebruiksdoelWoonfunctie: "true" })), weight: 1 },
  { name: "even/odd weeks", sample: tableSample(fromTable({ "afvalwijzerAfvalkalenderFrequentie[like]": "*even we*" })), weight: 1 },
  { name: "nth weekday of the month", sample: tableSample(fromTable({ "afvalwijzerAfvalkalenderFrequentie[like]": "*van de maand*" })), weight: 1 },
  { name: "every 4 weeks", sample: tableSample(fromTable({ afvalwijzerAfvalkalenderFrequentie: "om de 4 weken" })), weight: 1 },
  { name: "four-weekly lists", sample: tableSample(fromTable({ afvalwijzerPerXWeken: "4" })), weight: 1 },
  { name: "paper bundles", sample: tableSample(fromTable({ afvalwijzerBasisroutetypeCode: "PKPAKKET", gebruiksdoelWoonfunctie: "true" })), weight: 1 },
  { name: "underground (no days)", sample: tableSample(fromTable({ afvalwijzerBasisroutetypeCode: "OAT", gebruiksdoelWoonfunctie: "true" })), weight: 1 },
  { name: "at home by appointment", sample: tableSample(fromTable({ afvalwijzerBasisroutetypeCode: "THUISAFSPR", gebruiksdoelWoonfunctie: "true" })), weight: 1 }
]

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
    return (yield* Effect.flatMap(client.get(TABLE, { urlParams: params }), HttpClientResponse.schemaBodyJson(RawPage)))._embedded.afvalwijzer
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

type Outcome =
  | "dated" // found, with collections at the door
  | "atContainers" // found, everything goes to containers or on request
  | "notResidential" // Amsterdam lists it, but not as a home: not found, as it should be
  | "notInTable" // PDOK knows it, Amsterdam's table does not
  | "elsewhere" // resolved at another collector
  | "missedPlain" // a home Amsterdam lists, not found
  | "missedSuffix" // the same, with a letter or addition
  | "conflictingListings" // listed twice as a home, with different rules: Kliko refuses, as it should
  | `failed:${string}`

interface Tally {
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
      // Our own fixed wording or an error tag, never response content: safe to count.
      const detail = typeof error === "object" && error !== null && "_tag" in error
        ? (error instanceof CollectorUnavailable ? LiveOutcome.describe(error) : String(error._tag))
        : "error"
      return Effect.succeed(`failed:${detail}` satisfies Outcome)
    })
  )

const count = (outcomes: ReadonlyArray<Outcome>, outcome: Outcome) => outcomes.filter((o) => o === outcome).length

const sample = (stratum: Stratum, samples: number) =>
  Effect.gen(function*() {
    const tally: Tally = { fidelity: [], reasons: [], undatable: [], differentTypes: [], otherUnit: [], treeNotices: [] }
    const sampled = yield* stratum.sample(samples)
    const retried = yield* Effect.forEach(sampled, (s) => CoreTesting.retryFailedOnce(classify(s, tally)), { concurrency: 2 })
    const outcomes = CoreTesting.outcomesOf(retried)
    return {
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
 * Reasons Kliko may give for leaving a schedule out, as accepted in
 * VERIFICATION.md. A new one fails the check: it means the data changed.
 */
const KNOWN_UNRESOLVED: ReadonlyArray<string> = ["4-weekly without a start date"]

/** The same, read when the tests are defined: a stratum's time limit grows with its samples (rare strata draw slowly). */
const SAMPLES = Number(process.env["KLIKO_LIVE_SAMPLES"] ?? "4") || 4

/** Counts only: one JSON line per stratum, for VERIFICATION.md and the nightly summary. */
const report = (line: Record<string, unknown>) =>
  LiveSample.report({ entry: "amsterdam", ...line })

describe.skipIf(!LIVE)("live: Amsterdam, by stratum", () => {
  it.live.each(STRATA)("Amsterdam: $name", (stratum) =>
    Effect.gen(function*() {
      const tally = yield* sample(stratum, (yield* LiveSample.samplesWanted) * stratum.weight)
      report({ code: "0363", stratum: stratum.name, ...tally })
      // The checks in order (treeNotice.ts): the first that fails decides. Only Amsterdam's Christmas-tree notice,
      // through its last day and with everything else right, is "due" instead (the owner's decision of 25 December 2026).
      const verdict = TreeNotice.judgeStratum(tally, {
        today: yield* PlainDate.today(),
        accepted: KNOWN_UNRESOLVED,
        needsDated: stratum.name !== "Weesp" && stratum.name !== "four-weekly lists"
      })
      if (verdict.kind === "fail") {
        assert.fail(`${verdict.check} (failed ${tally.failed.length}, different days ${tally.differentDays.length}, elsewhere ${tally.elsewhere}, ` +
          `missed ${tally.missedPlain + tally.missedSuffix}, reasons ${JSON.stringify(tally.unresolved)}, tree notices ${tally.treeNotices})`)
      }
      if (verdict.kind === "due") assert.fail(`due: ${verdict.message}`)
    }).pipe(Effect.provide(stack)), Math.max(300_000, SAMPLES * Math.max(...STRATA.map((s) => s.weight)) * 12_000))
})

describe.skipIf(!LIVE)("live: Amsterdam's own answers", () => {
  const collector = Effect.map(Effect.service(Amsterdam), (api) => toCollector(Registry.registry, api))

  it.live("an unknown address is AddressNotFound", () =>
    Effect.gen(function*() {
      // 0000ZZ cannot exist: Dutch postcodes start at 1000.
      const query = yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" }))
      const error = yield* Effect.flip((yield* collector).findAddresses(query))
      assert.strictEqual(error._tag, "AddressNotFound")
    }).pipe(Effect.provide(sdk)), 30_000)

  it.live("a unit that does not exist is not found", () =>
    Effect.gen(function*() {
      const sampled = yield* LiveSample.someAddress({ code: "0363", filter: "*:*" })
      // No real address has the addition ZZ9.
      const query = yield* Effect.orDie(Address.toQuery({ postCode: sampled.input.postCode, houseNumber: sampled.input.houseNumber, addition: "ZZ9" }))
      const outcome = yield* (yield* collector).findAddresses(query).pipe(Effect.map(() => "found"), Effect.catch((e) => Effect.succeed(e._tag)))
      assert.strictEqual(outcome, "AddressNotFound")
    }).pipe(Effect.provide(Layer.merge(sdk, http))), 30_000)

  it.live("planned runs are still not published (due: compare with real dates once they are)", () =>
    Effect.gen(function*() {
      const watch = { watch: "Amsterdam planned runs published", code: "0363" }
      // Not `raw`: the description is served only when asked for its own type or any, and the old table's 404 is an answer.
      const client = yield* HttpClient.HttpClient
      // The dataset's own description of its tables; it names no address.
      const { paths } = yield* Effect.flatMap(
        HttpClient.filterStatusOk(client).get("https://api.data.amsterdam.nl/v1/afvalwijzer"),
        HttpClientResponse.schemaBodyJson(Schema.Struct({ paths: Schema.Record(Schema.String, Schema.Unknown) }))
      )
      const tables = Object.keys(paths)
      // The table withdrawn in December 2026: the description may not list a versioned table, so it is asked for too.
      const old = yield* client.get("https://api.data.amsterdam.nl/v1/afvalwijzer/v2/planningen/", { urlParams: { _pageSize: "1" } })
      const found = Reminders.plannedRuns(tables, old.status)
      report({ code: "0363", stratum: "planned runs", newTables: Reminders.newTables(tables).length, oldTableStatus: old.status })
      if (found === "unjudged") PublicationWatch.cannotJudge(watch)
      else PublicationWatch.remind({ ...watch, due: found === "due" })
      assert.notStrictEqual(found, "unjudged", "the dataset lists the table Kliko reads, and the withdrawn table answers 200 or 404")
      assert.strictEqual(found, "notYet", "due: Amsterdam's dataset has a new table, or v2/planningen is back; if it holds planned runs, compare Kliko's days with them (see VERIFICATION.md)")
    }).pipe(Effect.provide(http)), 30_000)
})

describe.skipIf(!LIVE)("live: reminders", () => {
  it.live("even/odd weeks: the registry knows how the weeks after the last known one are numbered", () =>
    Effect.gen(function*() {
      const today = yield* PlainDate.today()
      const until = Rule.knownUntil(Rule.Recurrence.Parity({ days: [1], even: true }), today, Registry.registry.parity)
      const left = Option.match(until, { onNone: () => -1, onSome: (end) => PlainDate.daysBetween(today, end) })
      PublicationWatch.remind({ watch: "Amsterdam even/odd weeks known", code: "0363", due: Reminders.parityDue(left) })
      assert.isAbove(
        left,
        5,
        `due: even/odd weeks are known until ${Option.getOrElse(until, () => "a past date")}. ` +
          "Check how Amsterdam numbers the weeks after it (its own calendar, or the parity of a sampled even/odd route) " +
          "and add a turn to Registry.parity (see VERIFICATION.md)."
      )
    }), 10_000)

  it.live("Amsterdam's Christmas-tree notice has not ended", () =>
    Effect.gen(function*() {
      // Shown every night while the strata may be due for it (treeNotice.ts); due from the day after it ends.
      const due = TreeNotice.treeNoticeReminderDue(yield* PlainDate.today())
      PublicationWatch.remind({ watch: `Amsterdam Christmas-tree notice on GFT rolcontainers, ends ${TreeNotice.TREE_NOTICE_LAST_DAY}`, code: "0363", due })
      assert.isFalse(due, `due: Amsterdam's Christmas-tree notice ended on ${TreeNotice.TREE_NOTICE_LAST_DAY}. A stratum that still meets it now fails; remove test/treeNotice.ts's exception.`)
    }), 10_000)

  it.live("the API key is not about to expire", () =>
    Effect.gen(function*() {
      // Only the expiry is read (the key is a JWT, its middle part a JSON payload); the key is never printed.
      const now = yield* Effect.clockWith((clock) => clock.currentTimeMillis)
      const reading = Reminders.keyExpiry((process.env["AMSTERDAM_API_KEY"] ?? "").trim(), (process.env["GITHUB_ACTIONS"] ?? "") !== "", now)
      if (reading.verdict === "skip") return // no key outside CI: Amsterdam's table is open without one
      // A key whose expiry cannot be read, or none in CI, is never "not due": it could expire unseen.
      if (reading.verdict === "unjudged") {
        PublicationWatch.cannotJudge({ watch: "Amsterdam API key expiry", code: "0363" })
        return assert.fail(`could not judge: ${reading.reason}`)
      }
      const daysLeft = Option.getOrElse(reading.daysLeft, () => 0)
      PublicationWatch.remind({ watch: "Amsterdam API key expiry", code: "0363", due: reading.verdict === "due" })
      assert.isAbove(daysLeft, 30, `due: the Amsterdam API key expires in ${daysLeft} days. Request a new one and replace the AMSTERDAM_API_KEY secret.`)
    }), 10_000)
})

/** The rule fields whose every value, among homes with days listed, the weekly survey reads. */
const SURVEYED: ReadonlyArray<string> = [
  "afvalwijzerBasisroutetypeCode",
  "afvalwijzerFractieCode",
  "afvalwijzerAfvalkalenderFrequentie",
  "afvalwijzerPerXWeken",
  "afvalwijzerOphaaldagen2",
  "afvalwijzerBuitenzettenVanafTot",
  "afvalwijzerAfvalkalenderMelding",
  "afvalwijzerAfvalkalenderVan",
  "afvalwijzerAfvalkalenderTot"
]
const HOMES_WITH_DAYS: ReadonlyArray<readonly [string, string]> = [["gebruiksdoelWoonfunctie", "true"], ["afvalwijzerOphaaldagen2[isnull]", "false"]]

/**
 * What the survey reads of each home row: its id (to check every row is read once) and the rule fields
 * Rule.read takes, never the address fields or `Waar` (which can name streets and numbers).
 */
const SURVEY_FIELDS: ReadonlyArray<string> = [
  "id",
  ...Object.keys(RuleRow.fields).filter((field) => !(field in AddressFields) && field !== "afvalwijzerWaar")
]
/** The address fields of a survey row, blank: Rule.read reads none of them, nor `Waar` but for its instruction text. */
const BLANK_ADDRESS = {
  bagNummeraanduidingId: "",
  straatnaam: null,
  huisnummer: 0,
  huisletter: null,
  huisnummertoevoeging: null,
  postcode: null,
  woonplaatsnaam: null,
  gebruiksdoelWoonfunctie: true,
  afvalwijzerWaar: null
}
/** Rows per survey page: about 585,000 home rows in December 2026 fit in 59 of Amsterdam's 100 pages. */
const SURVEY_PAGE_SIZE = 10_000
const SurveyPage = Schema.Struct({
  _embedded: Schema.Struct({ afvalwijzer: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)) }),
  page: Schema.Struct({ totalElements: Schema.optionalKey(Schema.Number) })
})

/**
 * The files of the Amsterdam App backend (github.com/Amsterdam/aapp_api_services, MPL-2.0) that decide how
 * it reads this table, with the content hash (git blob) of the version Kliko was compared with in December
 * 2026 (VERIFICATION.md, "Compared with Amsterdam's own apps"). A change means: read the diff, compare again,
 * then update the hash here.
 */
const AMSTERDAM_APP_READING: ReadonlyArray<readonly [string, string]> = [
  ["waste/interpret_frequencies.py", "f836d41615f6b720d08eef22d3a40adf8b3c6cdf"],
  ["waste/services/waste_collection_abstract.py", "ce63ccaa812064e4a25afea6b0d9201b3a6961d6"],
  ["waste/services/waste_collection.py", "ba30623d5a955de1b8f3b803b4bd2f2943742064"],
  ["waste/constants.py", "54c40090a06a504db8521640dece883af8a691ff"]
]

describe.skipIf(!WEEKLY)("live: Amsterdam, weekly", () => {
  it.live("every rule value in the whole table, among homes, is one Kliko reads or knowingly leaves out", () =>
    Effect.gen(function*() {
      const client = yield* raw
      const today = yield* PlainDate.today()
      const requests = { count: 0 }
      // Every home row once, in numbered pages ordered by id. No value is ever sent back as a filter (see survey.ts).
      const pageOf = (number: number, count: boolean) => {
        requests.count++
        return Effect.flatMap(
          client.get(TABLE, {
            urlParams: [
              ...HOMES_WITH_DAYS,
              ["_sort", "id"],
              ["_pageSize", String(SURVEY_PAGE_SIZE)],
              ["page", String(number)],
              ["_fields", SURVEY_FIELDS.join(",")],
              ...(count ? [["_count", "true"] as const] : [])
            ]
          }),
          HttpClientResponse.schemaBodyJson(SurveyPage)
        )
      }
      const first = yield* pageOf(1, true)
      const atStart = first.page.totalElements ?? 0
      assert.isAbove(atStart, 0, "the table lists homes")
      const pages = Survey.pagesFor(atStart, SURVEY_PAGE_SIZE)
      assert.isNumber(pages, String(pages))
      const survey = Survey.distinct(SURVEYED, { route: "afvalwijzerBasisroutetypeCode", fraction: "afvalwijzerFractieCode" })
      survey.add(first._embedded.afvalwijzer)
      // With one page, the first page's count is also the last page's.
      const atEnd = { count: atStart }
      const read = { pages: 1 }
      // At most about a request a second, and within a time for the table's size (survey.ts): cut off, it
      // reports how many pages it read, marked incomplete, and fails, instead of ending without counts.
      const rest = Effect.gen(function*() {
        for (let number = 2; number <= Number(pages); number++) {
          const started = yield* Clock.currentTimeMillis
          const page = yield* pageOf(number, number === Number(pages))
          survey.add(page._embedded.afvalwijzer)
          read.pages = number
          if (number === Number(pages)) atEnd.count = page.page.totalElements ?? 0
          else yield* Effect.sleep(Duration.millis(Survey.pauseMs((yield* Clock.currentTimeMillis) - started)))
        }
      })
      const finished = yield* Effect.timeoutOption(rest, Duration.millis(Survey.budgetMs(Number(pages))))
      if (Option.isNone(finished)) {
        report({
          code: "0363",
          stratum: "weekly survey",
          incomplete: true,
          pagesRead: read.pages,
          pages: Number(pages),
          rows: survey.ids().length,
          requests: requests.count
        })
        assert.fail(`the survey was cut off after ${read.pages} of ${pages} pages (${Survey.budgetMs(Number(pages)) / 1_000} s)`)
      }
      assert.deepStrictEqual(
        Survey.completeness({ atStart, atEnd: atEnd.count }, survey.ids()),
        [],
        "every home row read exactly once"
      )
      // Each value's first row, read by the SDK: its reading, or the reason it is left out. The row holds rule
      // fields only; the address fields Rule.read never looks at are blank.
      const readingOf = (row: Survey.SurveyRow) =>
        Effect.map(Schema.decodeUnknownEffect(RuleRow)({ ...BLANK_ADDRESS, ...row }), (decoded) => ({
          reading: Rule.Reading.$match(Rule.read(decoded, today), {
            NoPickup: () => "no pickup",
            Dated: () => "dated",
            Unresolved: ({ reason }) => `unresolved: ${reason}`
          }),
          treeNotice: TreeNotice.isTreeNotice(decoded)
        }))
      // `value` goes only into the local failure message (CI discards it); a notice's text could name a place.
      const outcomes: Array<{ readonly what: string; readonly value: string; readonly reading: string; readonly treeNotice: boolean }> = []
      for (const found of survey.values()) {
        const shown = found.what === "afvalwijzerAfvalkalenderMelding" ? "(notice text, not shown)" : JSON.stringify(found.value)
        outcomes.push({ what: found.what, value: shown, ...(yield* readingOf(found.row)) })
      }
      // Any other unknown value fails and is listed; only then does the Christmas-tree notice, through its last day,
      // make the test due (treeNotice.ts).
      const verdict = TreeNotice.judgeSurvey(
        outcomes.filter((o) => o.reading.startsWith("unresolved: ") && !KNOWN_UNRESOLVED.includes(o.reading.slice(12))),
        today
      )
      const unknown = verdict.kind === "fail" ? verdict.unknown : []
      const treeNoticeValues = verdict.kind === "due" ? verdict.values : 0
      // Counts and fixed reasons only: the example rows are homes, never logged.
      report({
        code: "0363",
        stratum: "weekly survey",
        values: outcomes.length,
        rows: survey.ids().length,
        requests: requests.count,
        readings: Object.fromEntries(Object.entries(Arr.groupBy(outcomes, (o) => o.reading)).map(([k, v]) => [k, v.length])),
        // Field and Kliko's fixed reason only: shown in the public summary.
        unknownRuleValues: Arr.dedupe(unknown.map((o) => `${o.what}: ${o.reading}`)),
        treeNoticeValues,
        treeNoticeUntil: TreeNotice.TREE_NOTICE_LAST_DAY
      })
      assert.deepStrictEqual(
        unknown.map((o) => `${o.what} = ${o.value}: ${o.reading}`),
        [],
        "rule values Kliko does not read (field = value: Kliko's reading). Map each in Rule.ts and the live oracle, or add the reason to KNOWN_UNRESOLVED (see .github/live-check.md)"
      )
      if (verdict.kind === "due") assert.fail(`due: ${TreeNotice.surveyDueMessage(verdict.values)}`)
    }).pipe(Effect.provide(http)), Survey.TEST_TIMEOUT_MS)

  it.live("Amsterdam's own app still reads the table the way Kliko was compared with", () =>
    Effect.gen(function*() {
      const token = (process.env["GITHUB_TOKEN"] ?? "").trim()
      const client = (yield* HttpClient.HttpClient).pipe(
        HttpClient.filterStatusOk,
        HttpClient.mapRequest(HttpClientRequest.setHeader("Accept", "application/vnd.github+json")),
        HttpClient.mapRequest((request) => token === "" ? request : HttpClientRequest.bearerToken(request, token))
      )
      const changed: Array<string> = []
      for (const [path, hash] of AMSTERDAM_APP_READING) {
        const file = yield* Effect.flatMap(
          client.get(`https://api.github.com/repos/Amsterdam/aapp_api_services/contents/${path}`),
          HttpClientResponse.schemaBodyJson(Schema.Struct({ sha: Schema.String }))
        )
        if (file.sha !== hash) changed.push(path)
      }
      report({ code: "0363", stratum: "Amsterdam app code", files: AMSTERDAM_APP_READING.length, changedAppFiles: changed })
      assert.deepStrictEqual(
        changed,
        [],
        "due: Amsterdam changed how its own app reads the table. Read the diff on github.com/Amsterdam/aapp_api_services, " +
          "compare with Rule.ts and the live oracle, then update AMSTERDAM_APP_READING and VERIFICATION.md"
      )
    }).pipe(Effect.provide(http)), 60_000)
})
