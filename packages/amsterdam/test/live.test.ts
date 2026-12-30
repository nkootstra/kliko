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
import { Address, Calendar, PlainDate, ResponseCache } from "@kliko/core"
import { Pdok } from "@kliko/pdok"
import { LiveSample, PublicationWatch } from "@kliko/pdok/testing"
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
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import { Amsterdam, Registry, Rule, toCollector } from "../src/index.ts"
import { ownAnswer, raw, sample, type Stratum, TABLE, watched } from "./liveClassify.ts"
import * as Reminders from "./reminders.ts"
import { AddressFields, RuleRow } from "../src/schemas/Wire.ts"
import * as Survey from "./survey.ts"
import * as TreeNotice from "./treeNotice.ts"

const LIVE = process.env["KLIKO_LIVE"] === "1"
/** The weekly checks (the whole-table survey, Amsterdam's app code): the nightly job sets this once a week. */
const WEEKLY = LIVE && process.env["KLIKO_LIVE_WEEKLY"] === "1"
const http = FetchHttpClient.layer
const sdk = Amsterdam.layer.pipe(Layer.provide(http))

/** The full stack: PDOK routes, Amsterdam answers. */
const stack = Calendar.layer(Effect.map(Effect.service(Amsterdam), (api) => Arr.of(toCollector(Registry.registry, api)))).pipe(
  Layer.provide(ResponseCache.layerNone),
  Layer.provide(Pdok.layer().pipe(Layer.provide(http))),
  Layer.provideMerge(sdk),
  Layer.provideMerge(http)
)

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
      // Through the file's stop (`ownAnswer`): stopped, unasked, once the host has stopped or refused the key.
      assert.strictEqual(yield* ownAnswer((yield* collector).findAddresses(query)), "AddressNotFound")
    }).pipe(Effect.provide(sdk)), 30_000)

  it.live("a unit that does not exist is not found", () =>
    Effect.gen(function*() {
      const sampled = yield* LiveSample.someAddress({ code: "0363", filter: "*:*" })
      // No real address has the addition ZZ9.
      const query = yield* Effect.orDie(Address.toQuery({ postCode: sampled.input.postCode, houseNumber: sampled.input.houseNumber, addition: "ZZ9" }))
      assert.strictEqual(yield* ownAnswer((yield* collector).findAddresses(query)), "AddressNotFound")
    }).pipe(Effect.provide(Layer.merge(sdk, http))), 30_000)

  it.live("planned runs are still not published (due: compare with real dates once they are)", () =>
    Effect.gen(function*() {
      const watch = { watch: "Amsterdam planned runs published", code: "0363" }
      // Not `raw`: the description is served only when asked for its own type or any, and the old table's 404 is an answer.
      const client = yield* HttpClient.HttpClient
      // The dataset's own description of its tables; it names no address.
      // Through the file's stop (`watched`): nothing asked once the host has stopped, and its refusal counts there.
      const { paths } = yield* watched(Effect.flatMap(
        HttpClient.filterStatusOk(client).get("https://api.data.amsterdam.nl/v1/afvalwijzer"),
        HttpClientResponse.schemaBodyJson(Schema.Struct({ paths: Schema.Record(Schema.String, Schema.Unknown) }))
      ))
      const tables = Object.keys(paths)
      // The table withdrawn in December 2026: the description may not list a versioned table, so it is asked for too.
      const old = yield* watched(client.get("https://api.data.amsterdam.nl/v1/afvalwijzer/v2/planningen/", { urlParams: { _pageSize: "1" } }))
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
        // Through the file's stop (`watched`): nothing asked once the host has stopped, and its refusal counts there.
        return watched(Effect.flatMap(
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
        ))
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
