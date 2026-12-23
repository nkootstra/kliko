/**
 * Contract test against the real service: the proof behind the registry, and
 * the canary for upstream drift. Skipped unless `KLIKO_LIVE=1`.
 *
 * For every served municipality it picks random addresses from PDOK at run
 * time and asks the full stack (PDOK locator, the Afvalinfolijn collectors)
 * about them.
 *
 * The oracle is the municipality's own calendar website on GSD's platform
 * (`bergen.afvalinfolijn.nl`, `afvalinzicht.nl`), sharing nothing with the
 * SDK: a session per address (its own cookie jar, never shared, stored or
 * logged) signed in with the postcode and number alone, as residents do, and
 * the month view (`/portaal/kalender`), one postback per month, read with the
 * oracle's own parser and its own table of the stream names residents see.
 * It is GSD's data through another door (the website, not the app API), so it
 * proves Kliko reads and cuts the days right, not that GSD's data is right.
 * The month view lists whole months; the oracle reads only the months from
 * today through the `to` Kliko was asked for, and compares the days up to `to`
 * and through 31 December of the last year with December days, as Kliko shows
 * them (`oracleWindow.ts`).
 *
 * Addresses are never written down or logged: only counts are. Nor are GSD's
 * ids, the session's cookie or the website's pages (they hold the address).
 *
 *   KLIKO_LIVE=1 bun run test
 *   KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=8 bun run test                 # more addresses per municipality
 *   KLIKO_LIVE=1 KLIKO_LIVE_REPORT=/tmp/afvalinfolijn.jsonl ...     # counts per municipality, one JSON line each
 */
import { assert, describe, it } from "@effect/vitest"
import { Calendar, CollectorUnavailable, PickupType, PlainDate, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import { Pdok } from "@kliko/pdok"
import { LiveOutcome, LiveSample, PublicationWatch } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import type * as Cookies from "effect/http/Cookies"
import * as HttpBody from "effect/http/HttpBody"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import { Afvalinfolijn, collectors, Registry } from "../src/index.ts"
import * as Watches from "./watches.ts"
import { keptDays, monthsThrough } from "./oracleWindow.ts"

const http = FetchHttpClient.layer
const sdk = Afvalinfolijn.layer.pipe(Layer.provide(http))

/** The full stack: PDOK routes, the Afvalinfolijn collectors answer. */
const stack = Calendar.layer(collectors).pipe(
  Layer.provide(ResponseCache.layerNone),
  Layer.provide(Pdok.layer().pipe(Layer.provide(http))),
  Layer.provideMerge(sdk),
  Layer.provideMerge(http)
)

/** What happened to one address, as a tag: errors are reduced to their tag, so a failure never prints the address. */
type Outcome =
  | "nextYear" // resolved at the expected collector; regular pickups after January next year
  | "thisYearOnly" // resolved; pickups, but none next calendar year
  | "noSchedulePlain" // resolved; no pickups at the door, no letter or addition
  | "noScheduleSuffix" // resolved; no pickups at the door, with a letter or addition
  | "elsewhere" // resolved at another collector
  | "missedPlain" // not found, no letter or addition
  | "missedSuffix" // not found or ambiguous, with a letter or addition
  | `failed:${string}` // anything else, by error tag, twice in a row
  | `flaky:${string}` // failed once, then answered: reported, not failing

/** Not a collection at the door: never what makes a calendar "next year". */
const NOT_REGULAR: ReadonlyArray<string> = ["MOBILE_DROP_OFF"]

/** Stream names no table maps, seen and accepted as "check with your collector" (see VERIFICATION.md). None so far. */
const KNOWN_UNMAPPED: ReadonlyArray<string> = []

/** The oracle got an answer it does not expect: a status, or a page it cannot read. Never its URL or body. */
class OracleError extends Schema.TaggedError<OracleError>()("OracleError", { what: Schema.String }) {}

/** The website per collector, and what each stream name on it is in Kliko: the oracle's own table, not the registry's. */
const SITES: Record<string, { readonly host: string; readonly labels: Record<string, string> }> = {
  bergenlimburg: {
    host: "https://bergen.afvalinfolijn.nl",
    labels: { Restafval: "GREY", "GFT+E afval": "GREEN", "PMD afval": "PACKAGES", "Oud papier": "PAPER", KCA: "MOBILE_DROP_OFF" }
  },
  oosterhout: {
    host: "https://afvalinzicht.nl",
    labels: {
      "Fijn huishoudelijk restafval": "GREY",
      "Groente, fruit en tuinafval": "GREEN",
      "Plastic, Blik en Drankenkartons": "PACKAGES",
      Papier: "PAPER",
      Kerstbomen: "TREE"
    }
  }
}

const MONTHS = ["januari", "februari", "maart", "april", "mei", "juni", "juli", "augustus", "september", "oktober", "november", "december"]

const decodeEntities = (text: string) =>
  text.replace(/&#(\d+);/g, (_, n: string) => String.fromCharCode(Number(n))).replace(/&amp;/g, "&").replace(/&quot;/g, "\"").replace(/&#39;/g, "'")

/** Every hidden form field of a WebForms page, by name: what a postback must send back. */
const hiddenFields = (page: string): Record<string, string> =>
  Object.fromEntries(Arr.getSomes(Arr.map(page.match(/<input\b[^>]*>/g) ?? [], (tag) => {
    const attributes = Object.fromEntries(Arr.map([...tag.matchAll(/(\w+)="([^"]*)"/g)], (m) => [m[1] ?? "", decodeEntities(m[2] ?? "")]))
    const name = attributes["name"]
    return attributes["type"] === "hidden" && name !== undefined ? Option.some([name, attributes["value"] ?? ""] as const) : Option.none()
  })))

/** The days of one month view, as `{ date, label }`: each `kalender-item`'s bold `weekday day month` and its stream links' titles. */
const monthDays = (page: string, year: number, month: number): Option.Option<ReadonlyArray<{ readonly date: string; readonly label: string }>> => {
  const heading = /<h\d class="card-title">[^<]*?(\p{L}+) (\d{4})<\/h\d>/u.exec(page)
  if (heading === null || (heading[1] ?? "").toLowerCase() !== MONTHS[month - 1] || Number(heading[2]) !== year) return Option.none()
  const items = [...page.matchAll(/<div class='kalender-item[^']*'>([\s\S]*?)<\/div><\/div>/g)]
  return Option.some(Arr.flatMap(items, (item) => {
    const body = item[1] ?? ""
    const day = /<b>\s*\p{L}+\s+(\d{1,2})\s+(\p{L}+)\s*<\/b>/u.exec(body)
    const index = MONTHS.indexOf((day?.[2] ?? "").toLowerCase())
    if (day === null || index < 0) return []
    const date = `${year}-${String(index + 1).padStart(2, "0")}-${String(Number(day[1])).padStart(2, "0")}`
    return Arr.map([...body.matchAll(/title='([^']*)'/g)], (t) => ({ date, label: decodeEntities(t[1] ?? "").trim() }))
  }))
}

const form = (fields: Record<string, string>) => HttpBody.urlParams(Object.entries(fields))

/**
 * The oracle: every day and stream the municipality's website shows for an address from today through
 * `to`, as `date|stream`, through 31 December of the last year with December days (`oracleWindow.ts`). One session per address,
 * signed in with postcode and number (letter and addition in the site's one field); nothing of the SDK's.
 * A refused sign-in is an address the website does not know either.
 */
const publishedDays = (collectorId: string, input: LiveSample.Sampled["input"], today: string, to: string) =>
  Effect.gen(function*() {
    const site = SITES[collectorId]
    if (site === undefined) return yield* new OracleError({ what: "no website for this collector" })
    const jar = yield* Ref.make<ReadonlyArray<Cookies.Cookie>>([])
    const client = (yield* HttpClient.HttpClient).pipe(
      HttpClient.withCookiesRef(jar),
      HttpClient.transformResponse(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }))
    )
    const paced = <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.andThen(Effect.sleep("1200 millis"), effect)
    const start = yield* paced(client.get(`${site.host}/`))
    if (start.status !== 200) return yield* new OracleError({ what: `start HTTP ${start.status}` })
    const signedIn = yield* paced(client.post(`${site.host}/`, {
      body: form({
        ...hiddenFields(yield* start.text),
        "ctl00$MainContent$login$adr_postcode": input.postCode,
        "ctl00$MainContent$login$adr_huisnr": String(input.houseNumber),
        "ctl00$MainContent$login$adr_toevoeging": `${input.houseLetter}${input.addition}`,
        "ctl00$MainContent$login$btn_login": "Aanmelden"
      })
    }))
    // A known address is sent on to the portal; an unknown one gets the start page again.
    if (signedIn.status === 200) return { days: [], refused: true }
    if (signedIn.status !== 302 || !(signedIn.headers["location"] ?? "").includes("portaal")) {
      return yield* new OracleError({ what: `sign-in HTTP ${signedIn.status}` })
    }
    const opened = yield* paced(client.get(`${site.host}/portaal/kalender`))
    if (opened.status !== 200) return yield* new OracleError({ what: `month view HTTP ${opened.status}` })
    const months = monthsThrough(today, to)
    const last = yield* Ref.make(yield* opened.text)
    const perMonth = yield* Effect.forEach(months, ({ y, m }) =>
      Effect.gen(function*() {
        const answered = yield* paced(client.post(`${site.host}/portaal/kalender`, {
          body: form({
            ...hiddenFields(yield* Ref.get(last)),
            "ctrl_content$cms_kalender$kld": String(m),
            "ctrl_content$cms_kalender$kld_jaar": String(y),
            "ctrl_content$cms_kalender$btn_set": "test"
          })
        }))
        if (answered.status !== 200) return yield* new OracleError({ what: `month HTTP ${answered.status}` })
        const page = yield* answered.text
        yield* Ref.set(last, page)
        return yield* Option.match(monthDays(page, y, m), {
          onNone: () => Effect.fail(new OracleError({ what: "a month view without its heading" })),
          onSome: Effect.succeed
        })
      }))
    const kept = keptDays(Arr.flatten(perMonth), today, to)
    return { days: Arr.dedupe(Arr.map(kept, (d) => `${d.date}|${site.labels[d.label] ?? d.label}`)), refused: false }
  })

/** GSD's API, read raw: which of GSD's municipalities know an address. For the neighbour checks only; never logged. */
const municipalitiesKnowing = (input: LiveSample.Sampled["input"]) =>
  Effect.gen(function*() {
    const huisnr = Arr.join(Arr.filter([String(input.houseNumber), input.houseLetter, input.addition], (p) => p !== ""), " ")
    const response = yield* (yield* HttpClient.HttpClient).post("https://api.afvalinfolijn.nl/", {
      body: HttpBody.text(JSON.stringify({ Request: { cmd: 1, info: { adr_postcode: input.postCode, adr_huisnr: huisnr } } }), "application/json")
    })
    if (response.status !== 200) return yield* new OracleError({ what: `api HTTP ${response.status}` })
    const body = yield* Schema.decodeUnknownEffect(Schema.Struct({ adressen: Schema.Array(Schema.Struct({ adm_id: Schema.Int })) }))(yield* response.json).pipe(
      Effect.mapError(() => new OracleError({ what: "an api answer it cannot read" }))
    )
    return Arr.dedupe(Arr.map(body.adressen, (row) => row.adm_id))
  })

/**
 * GSD's API, read raw, for the due checks only (never logged): for an address GSD knows exactly, how many
 * days it lists and how many fall in December of `year`; none when GSD has no exact row for it.
 */
const decemberDays = (input: LiveSample.Sampled["input"], year: number) =>
  Effect.gen(function*() {
    const http = yield* HttpClient.HttpClient
    const ask = (cmd: number, info: Record<string, string | number>) =>
      Effect.gen(function*() {
        const r = yield* http.post("https://api.afvalinfolijn.nl/", {
          body: HttpBody.text(JSON.stringify({ Request: { cmd, info } }), "application/json")
        })
        if (r.status !== 200) return yield* new OracleError({ what: `api HTTP ${r.status}` })
        return yield* r.json
      }).pipe(Effect.mapError((e) => (e instanceof OracleError ? e : new OracleError({ what: "api transport" }))))
    const huisnr = Arr.join(Arr.filter([String(input.houseNumber), input.houseLetter, input.addition], (p) => p !== ""), " ")
    const squash = (t: string | null) => (t ?? "").replace(/[\s-]/g, "").toUpperCase()
    const rows = yield* Schema.decodeUnknownEffect(Schema.Struct({
      adressen: Schema.Array(Schema.Struct({
        adm_id: Schema.Int,
        adr_id: Schema.Int,
        adr_postcode: Schema.String,
        adr_huisnummer: Schema.Union([Schema.String, Schema.Int]),
        adr_huisletter: Schema.NullOr(Schema.String),
        adr_toevoeging: Schema.NullOr(Schema.String)
      }))
    }))(yield* ask(1, { adr_postcode: input.postCode, adr_huisnr: huisnr })).pipe(Effect.mapError(() => new OracleError({ what: "an api answer it cannot read" })))
    const exact = Arr.filter(rows.adressen, (r) =>
      squash(r.adr_postcode) === input.postCode && String(r.adr_huisnummer).trim() === String(input.houseNumber) &&
      squash(r.adr_huisletter) === input.houseLetter.toUpperCase() && squash(r.adr_toevoeging) === input.addition.toUpperCase())
    const row = exact[0]
    if (row === undefined) return Option.none<{ readonly days: number; readonly december: number }>()
    yield* Effect.sleep("1200 millis")
    const days = yield* Schema.decodeUnknownEffect(Schema.Struct({ inzameldagen: Schema.Array(Schema.Struct({ rtd_datum: Schema.String })) }))(
      yield* ask(4, { adm_id: row.adm_id, adr_id: row.adr_id })
    ).pipe(Effect.mapError(() => new OracleError({ what: "an api answer it cannot read" })))
    return Option.some({
      days: days.inzameldagen.length,
      december: Arr.filter(days.inzameldagen, (d) => d.rtd_datum.startsWith(`${year}-12`)).length
    })
  })

interface Tallies {
  readonly seen: Array<string>
  readonly fidelity: Array<string>
  /** Addresses Kliko found that the website refuses, by whether Kliko showed days. */
  readonly refused: Array<"refusedEmpty" | "refusedWithDays">
  /** Addresses Kliko did not find, by whether the website knows them. */
  readonly missed: Array<"missedSiteRefuses" | "missedSiteKnows">
  /** For each home: the kerbside types that stop while another goes on (`CoreTesting.stoppedTypes`). */
  readonly stopped: Array<ReadonlyArray<string>>
}

const classify = (collectorId: string, sampled: LiveSample.Sampled, tallies: Tallies) =>
  Effect.gen(function*() {
    const calendar = yield* Calendar.Calendar
    const today = yield* PlainDate.today()
    // The window Kliko is asked about, and the only one the oracle reads.
    const to = PlainDate.addDays(today, 400)
    const resolved = yield* Effect.result(calendar.resolve(sampled.input))
    if (resolved._tag === "Failure") {
      // Kliko did not find it: does the website know it? (Explains the misses; never the address.)
      const site = yield* publishedDays(collectorId, sampled.input, today, to)
      tallies.missed.push(site.refused ? "missedSiteRefuses" : "missedSiteKnows")
      return yield* Effect.fail(resolved.failure)
    }
    const at = resolved.success
    if (at.collector.id !== collectorId) return "elsewhere" satisfies Outcome
    const pickups = yield* calendar.pickups(at, { from: today, to })
    // Every day and stream the website shows, and no other.
    const shown = Arr.dedupe(Arr.map(pickups, (p) => `${p.date}|${PickupType.key(p.type)}`))
    const published = yield* publishedDays(collectorId, sampled.input, today, to)
    if (published.refused) tallies.refused.push(shown.length === 0 ? "refusedEmpty" : "refusedWithDays")
    else tallies.fidelity.push(CoreTesting.compareDays(published.days, shown))
    tallies.seen.push(...Arr.map(Arr.filter(pickups, (p) => PickupType.PickupType.guards.Unknown(p.type)), (p) => PickupType.key(p.type)))
    const regular = Arr.filter(pickups, (p) => !Arr.contains(NOT_REGULAR, PickupType.key(p.type)) && !PickupType.PickupType.guards.Unknown(p.type))
    if (regular.length === 0) return (sampled.hasSuffix ? "noScheduleSuffix" : "noSchedulePlain") satisfies Outcome
    // In December, next year must be published: a pickup after January. The rest of the year the
    // calendar must still run ahead (a pickup more than two weeks out). A dated switch moves the bar
    // to this collector's own window in the municipality (see `reach`).
    const reach = CoreTesting.reach(today, CoreTesting.windowAt(calendar.collectors, at))
    tallies.stopped.push(CoreTesting.stoppedTypes(regular, today, CoreTesting.windowAt(calendar.collectors, at)))
    return (Arr.some(regular, (p) => p.date > reach) ? "nextYear" : "thisYearOnly") satisfies Outcome
  }).pipe(
    Effect.catch((error): Effect.Effect<Outcome> => {
      if (typeof error !== "object" || error === null || !("_tag" in error)) return Effect.succeed("failed:untagged" satisfies Outcome)
      // Our own fixed wording, never response content: safe to count.
      if (error instanceof CollectorUnavailable) return Effect.succeed(LiveOutcome.failed(error) satisfies Outcome)
      if (error._tag === "OracleError" && "what" in error) return Effect.succeed(`failed:oracle ${String(error.what)}` satisfies Outcome)
      const missed: Outcome = sampled.hasSuffix || error._tag === "AmbiguousAddress" ? "missedSuffix" : "missedPlain"
      const failed: Outcome = `failed:${String(error._tag)}`
      return Effect.succeed(error._tag === "AddressNotFound" || error._tag === "AmbiguousAddress" ? missed : failed)
    })
  )

/** An error reduced to its tag: a request in it would print the address. */
/** An error as its tag alone, and PDOK's status when it refused a draw (`SampleFailed HTTP 429`), so the summary sees the refusal. */
const tagOnly = (error: unknown): string => LiveSample.failureTag(error)

const count = (outcomes: ReadonlyArray<Outcome>, outcome: Outcome) => Arr.filter(outcomes, (o) => o === outcome).length

/** Each address opens a session on the website and walks its months; one at a time, with a pause. */
const PACE = "2 seconds"

/** Asks about `samples` random addresses in an area, one at a time; returns counts only. */
const sample = (collectorId: string, area: LiveSample.Area, samples: number) =>
  Effect.gen(function*() {
    const tallies: Tallies = { seen: [], fidelity: [], refused: [], missed: [], stopped: [] }
    const sampled = yield* LiveSample.randomAddresses(area, samples)
    const outcomes = yield* Effect.forEach(sampled, (s) =>
      CoreTesting.retryFailedOnce(classify(collectorId, s, tallies)).pipe(Effect.tap(() => Effect.sleep(PACE))))
    return {
      tried: outcomes.length,
      withSuffix: Arr.filter(sampled, (x) => x.hasSuffix).length,
      nextYear: count(outcomes, "nextYear"),
      thisYearOnly: count(outcomes, "thisYearOnly"),
      stoppedTypes: CoreTesting.countStopped(tallies.stopped),
      noSchedulePlain: count(outcomes, "noSchedulePlain"),
      noScheduleSuffix: count(outcomes, "noScheduleSuffix"),
      refusedBySite: tallies.refused.length,
      refusedBySiteWithDays: Arr.filter(tallies.refused, (r) => r === "refusedWithDays").length,
      elsewhere: count(outcomes, "elsewhere"),
      missedPlain: count(outcomes, "missedPlain"),
      missedSuffix: count(outcomes, "missedSuffix"),
      missedSiteRefusesToo: Arr.filter(tallies.missed, (m) => m === "missedSiteRefuses").length,
      missedSiteKnows: Arr.filter(tallies.missed, (m) => m === "missedSiteKnows").length,
      failed: Arr.filter(outcomes, (o) => o.startsWith("failed:")),
      flaky: Arr.filter(outcomes, (o) => o.startsWith("flaky:")),
      unknownTypes: Arr.dedupe(tallies.seen),
      sameDaysAsPublished: Arr.filter(tallies.fidelity, (f) => f === "same").length,
      differentDays: Arr.filter(tallies.fidelity, (f) => f !== "same")
    }
  })

const SAMPLES = Number(process.env["KLIKO_LIVE_SAMPLES"] ?? "4")
const timeoutFor = (samples: number) => 120_000 + samples * 60_000

/** Counts only: one JSON line per municipality, for VERIFICATION.md and the nightly summary. */
const report = LiveSample.report

type Tally = Effect.Success<ReturnType<typeof sample>>

const proven = (tally: Tally) => {
  assert.deepStrictEqual(tally.failed, [], "no lookup failed")
  assert.deepStrictEqual(tally.differentDays, [], "Kliko shows exactly the days and streams the municipality's website shows")
  assert.strictEqual(tally.elsewhere, 0, "no address resolves at another collector")
  assert.isAbove(tally.nextYear, 0, "random addresses here resolve with next year's pickups")
  assert.strictEqual(tally.thisYearOnly, 0, "no address has pickups this year but none next year")
  // Kliko answers "not found" only for an address the website does not know either.
  assert.strictEqual(tally.missedSiteKnows, 0, "every address Kliko does not find is one the website does not know")
  // An address Kliko found must be one the website shows: a refused one with days would be another household's.
  assert.strictEqual(tally.refusedBySiteWithDays, 0, "no address Kliko shows days for is unknown to the website")
  assert.deepStrictEqual(Arr.difference(tally.unknownTypes, KNOWN_UNMAPPED), [], "every stream listed is mapped or known")
}

const served = Arr.flatMap(Registry.entries, (entry) => Arr.map(entry.served, (municipality) => ({ collector: entry.id, municipality })))

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: every served municipality", () => {
  it.live.each(served)("$collector: $municipality.name", ({ collector, municipality }) =>
    Effect.gen(function*() {
      const tally = yield* sample(collector, { code: municipality.code }, yield* LiveSample.samplesWanted)
      report({ entry: collector, code: municipality.code, ...tally })
      proven(tally)
    }).pipe(Effect.provide(stack)), timeoutFor(SAMPLES))
})

/** GSD's municipality ids Kliko answers for: no neighbour's address may resolve at one of them. */
const OURS = Arr.map(Registry.entries, (e) => e.municipalityId)

/**
 * Neighbours: Gennep (still on GSD's platform as its own municipality until Dar takes over on
 * 1 January 2027), Venray, Breda and Dongen are never answered as Bergen (L) or Oosterhout.
 */
const NEIGHBOURS = [
  { code: "0907", name: "Gennep" },
  { code: "0984", name: "Venray" },
  { code: "0758", name: "Breda" },
  { code: "0766", name: "Dongen" }
]

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: neighbours and left out", () => {
  it.live.each(NEIGHBOURS)("$name is never Bergen (L)'s or Oosterhout's on GSD's platform", ({ code }) =>
    Effect.gen(function*() {
      const found = yield* Effect.forEach(Arr.makeBy(4, () => code), (c) =>
        LiveSample.someAddress({ code: c }).pipe(
          Effect.flatMap((s) => municipalitiesKnowing(s.input)),
          Effect.mapError(tagOnly),
          Effect.tap(() => Effect.sleep("2 seconds"))
        ))
      assert.deepStrictEqual(Arr.filter(Arr.flatten(found), (id) => Arr.contains(OURS, id)), [])
    }).pipe(Effect.provide(http)), 90_000)

  /**
   * Each watch's plan: its homes, pace and probe time limit, also its test's time limit
   * (`PublicationWatch.testTimeout`). `municipalitiesKnowing` sends one raw request, `decemberDays` two.
   */
  const TEXEL_CONTROL: PublicationWatch.Plan = { homes: 2, pace: "2 seconds", probeTimeout: PublicationWatch.rawRequests(1) }
  const TEXEL_WATCH: PublicationWatch.Plan = { homes: 4, pace: "2 seconds", probeTimeout: PublicationWatch.rawRequests(1) }
  const LANDSMEER_CONTROL: PublicationWatch.Plan = { homes: 2, pace: "2 seconds", probeTimeout: PublicationWatch.rawRequests(2) }
  const LANDSMEER_WATCH: PublicationWatch.Plan = { homes: 4, pace: "2 seconds", probeTimeout: PublicationWatch.rawRequests(2) }

  it.live("Texel: not due until its addresses are on GSD's platform", () =>
    Effect.gen(function*() {
      // GSD's answer for an address it does not know is an empty list, so an empty answer is judged only
      // beside a control: GSD must know some home in Oosterhout, which it serves, in the same run.
      const control = yield* PublicationWatch.probe({
        ...TEXEL_CONTROL,
        area: { code: "0826" },
        probe: (s) => Effect.map(municipalitiesKnowing(s.input), Watches.knownControl)
      })
      const counts = yield* PublicationWatch.probe({
        ...TEXEL_WATCH,
        area: { code: "0448" },
        probe: (s) => Effect.map(municipalitiesKnowing(s.input), Watches.texel)
      })
      // Without the control, an empty answer judges nothing: the watch is due (a known Texel home) or could not judge.
      const controlled = PublicationWatch.verdict(control) === "notYet"
      const judged = PublicationWatch.controlled(counts, control)
      const verdict = PublicationWatch.verdict(judged)
      PublicationWatch.report({ watch: "Texel on GSD's platform", code: "0448", counts: judged, verdict })
      assert.strictEqual(
        verdict,
        "notYet",
        controlled || verdict === "due"
          ? PublicationWatch.message(verdict, judged, "Texel's addresses are now on GSD's platform. Prove it with this test and serve it (see .github/live-check.md)")
          : `could not judge: GSD knew none of ${control.asked} sampled Oosterhout homes (the control), so an empty answer for Texel means nothing`
      )
    }).pipe(Effect.provide(http)), PublicationWatch.testTimeout(TEXEL_CONTROL, TEXEL_WATCH))

  /** The first year Landsmeer's calendar lacks (December 2026: GSD lists only December 2026 days). */
  const LANDSMEER_MISSING_YEAR = 2027

  it.live("Landsmeer: not due until GSD lists its next calendar", () =>
    Effect.gen(function*() {
      // The control: GSD lists days for an Oosterhout home in the same run, so its day service answers.
      const control = yield* PublicationWatch.probe({
        ...LANDSMEER_CONTROL,
        area: { code: "0826" },
        probe: (s) => Effect.map(decemberDays(s.input, LANDSMEER_MISSING_YEAR), Watches.servedControl)
      })
      const counts = PublicationWatch.controlled(
        yield* PublicationWatch.probe({
          ...LANDSMEER_WATCH,
          area: { code: "0415" },
          probe: (s) => Effect.map(decemberDays(s.input, LANDSMEER_MISSING_YEAR), Watches.landsmeer)
        }),
        control
      )
      const verdict = PublicationWatch.verdict(counts)
      PublicationWatch.report({ watch: `Landsmeer ${LANDSMEER_MISSING_YEAR}`, code: "0415", counts, verdict })
      assert.strictEqual(
        verdict,
        "notYet",
        PublicationWatch.message(verdict, counts, `Landsmeer now lists December ${LANDSMEER_MISSING_YEAR} on GSD's platform. Prove it with this test and serve it (see .github/live-check.md)`)
      )
    }).pipe(Effect.provide(http)), PublicationWatch.testTimeout(LANDSMEER_CONTROL, LANDSMEER_WATCH))
})
