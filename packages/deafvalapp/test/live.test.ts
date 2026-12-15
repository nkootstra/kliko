/**
 * Contract test against the real service: the proof behind the registry, and
 * the canary for upstream drift. Skipped unless `KLIKO_LIVE=1`.
 *
 * For every served municipality it picks random addresses from PDOK at run
 * time and asks the full stack (PDOK locator, PDOK's address register, the
 * DeAfvalApp collectors) about them; also per stratum: Helmond's two pilot
 * districts (Dierdonk, 't Hout, where residual waste goes four-weekly in
 * 2027) and the main towns of Land van Cuijk's five former municipalities.
 *
 * The oracle is DeAfvalApp's own website, sharing nothing with the SDK: a
 * session per address (its own cookie jar, never shared, stored or logged)
 * and the calendar file the site offers for download, read with the oracle's
 * own parser and its own table of the labels residents see. The file lists
 * days from today, so that is the window compared.
 *
 * Addresses are never written down or logged: only counts are. Nor are the
 * file's LOCATION lines, the session's cookies or its redirect URL (they all
 * hold the address).
 *
 *   KLIKO_LIVE=1 bun run test
 *   KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=8 bun run test               # more addresses per municipality
 *   KLIKO_LIVE=1 KLIKO_LIVE_REPORT=/tmp/deafvalapp.jsonl ...      # counts per municipality, one JSON line each
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Calendar, PickupType, PlainDate, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import { Pdok } from "@kliko/pdok"
import { LiveSample, PublicationWatch } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import type * as Cookies from "effect/http/Cookies"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import { collectors, DeAfvalApp, Registry, toCollector } from "../src/index.ts"

const http = FetchHttpClient.layer
const sdk = DeAfvalApp.layer.pipe(Layer.provide(Pdok.layerRegister()), Layer.provide(http))

/** The full stack: PDOK routes and lists addresses, the DeAfvalApp collectors answer. */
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
  | "missedSuffix" // not found or ambiguous, with a letter or addition (also a unit DeAfvalApp has no days for while its bare number has)
  | `failed:${string}` // anything else, by error tag, twice in a row
  | `flaky:${string}` // failed once, then answered: reported, not failing

const NOT_REGULAR: ReadonlyArray<string> = ["TREE"]

/** Codes no table maps, seen and accepted as "check with your collector" (see VERIFICATION.md). None so far. */
const KNOWN_UNMAPPED: ReadonlyArray<string> = []

/** The oracle got an answer it does not expect: a status, or a redirect elsewhere. Never its URL or body. */
class OracleError extends Schema.TaggedError<OracleError>()("OracleError", { what: Schema.String }) {}

/**
 * What each label in DeAfvalApp's calendar file is in Kliko, per collector, as the oracle reads the
 * file's own names (see VERIFICATION.md): its own table, not the SDK's code tables. A label not
 * listed stays under its own name, so a new stream shows as a difference.
 */
const LAND_VAN_CUIJK_LABELS: Record<string, string> = {
  Restafval: "GREY",
  "GFT+E": "GREEN",
  PMD: "PACKAGES",
  "Papier/Karton": "PAPER",
  Kerstboom: "TREE"
}
const ORACLE_LABELS: Record<string, Record<string, string>> = {
  helmond: { Rest: "GREY", GFT: "GREEN", PMD: "PACKAGES", Papier: "PAPER", Kerstboom: "TREE" },
  landvancuijk: LAND_VAN_CUIJK_LABELS,
  boekel: LAND_VAN_CUIJK_LABELS
}

const SITE = "https://www.deafvalapp.nl/calendar"

/** Every all-day event in a calendar file, as `{ date, label }`: unfolded lines, `DTSTART;VALUE=DATE` and `SUMMARY`. */
const icsEvents = (ics: string): ReadonlyArray<{ readonly date: string; readonly label: string }> =>
  Arr.getSomes(Arr.map(ics.replace(/\r?\n[ \t]/g, "").split("BEGIN:VEVENT").slice(1), (event) => {
    const start = /^DTSTART;VALUE=DATE:(\d{4})(\d{2})(\d{2})\s*$/m.exec(event)
    const summary = /^SUMMARY:(.*?)\s*$/m.exec(event)
    return start === null || summary === null
      ? Option.none()
      : Option.some({ date: `${start[1]}-${start[2]}-${start[3]}`, label: summary[1] ?? "" })
  }))

/**
 * The oracle: every day and stream DeAfvalApp's website shows for an address from today, as
 * `date|stream`, and the last day it is complete to (31 December of the last year with December
 * days). One session per address, with its own cookie jar; nothing of the SDK's.
 */
const publishedDays = (collectorId: string, input: LiveSample.Sampled["input"]) =>
  Effect.gen(function*() {
    const jar = yield* Ref.make<ReadonlyArray<Cookies.Cookie>>([])
    const client = (yield* HttpClient.HttpClient).pipe(
      HttpClient.withCookiesRef(jar),
      HttpClient.transformResponse(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }))
    )
    const opened = yield* client.get(`${SITE}/kalender_sessie.jsp`, {
      urlParams: {
        land: "NL",
        postcode: input.postCode.replace(/\s/g, "").toUpperCase(),
        huisnr: String(input.houseNumber),
        huisnrtoev: `${input.houseLetter}${input.addition}`
      }
    })
    // A supported address opens the dashboard; an unsupported one is sent back to the start page.
    const to = opened.headers["location"] ?? ""
    // A refused address is one the site shows no days for (counted apart, so a change shows).
    if (opened.status === 302 && to.includes("kalender_start.jsp")) return { days: [], refused: true }
    if (opened.status !== 302 || !to.includes("kalender_dashboard.jsp")) return yield* new OracleError({ what: `session HTTP ${opened.status}` })
    const file = yield* client.get(`${SITE}/afvalkalender.ics`)
    if (file.status !== 200) return yield* new OracleError({ what: `calendar file HTTP ${file.status}` })
    const events = icsEvents(yield* file.text)
    const labels = ORACLE_LABELS[collectorId] ?? {}
    const lastDecember = Arr.last(Arr.sort(Arr.filter(Arr.map(events, (e) => e.date), (d) => d.slice(5, 7) === "12"), Order.String))
    const through = Option.map(lastDecember, (d) => `${d.slice(0, 4)}-12-31`)
    const kept = Arr.filter(events, (e) => Option.match(through, { onNone: () => true, onSome: (end) => e.date <= end }))
    return { days: Arr.dedupe(Arr.map(kept, (e) => `${e.date}|${labels[e.label] ?? e.label}`)), refused: false }
  })

/** DeAfvalApp's data service, read raw: the days it lists for an address, past ones included. For checks outside the SDK. */
const rawDayCount = (input: { readonly postCode: string; readonly houseNumber: number; readonly extension: string }) =>
  Effect.gen(function*() {
    const response = yield* (yield* HttpClient.HttpClient).get("https://dataservice.deafvalapp.nl/dataservice/DataServiceServlet", {
      urlParams: { service: "OPHAALSCHEMA", land: "NL", postcode: input.postCode, straatId: "0", huisnr: String(input.houseNumber), huisnrtoev: input.extension }
    })
    if (response.status !== 200) return yield* new OracleError({ what: `data service HTTP ${response.status}` })
    const body = yield* response.text
    return { days: Arr.flatMap(body.split(/\r?\n/), (line) => Arr.filter(line.split(";").slice(1), (d) => /^\d{2}-\d{2}-\d{4}$/.test(d))) }
  })

interface Tallies {
  readonly seen: Array<string>
  readonly fidelity: Array<string>
  /** Per address without pickups at the door that has a letter or addition: whether its bare number lists days. */
  readonly bare: Array<"bareHasDays" | "bareEmpty">
  /** Addresses Kliko found that DeAfvalApp's website refuses ("ongeldig of niet ondersteund"), by whether Kliko showed days. */
  readonly refused: Array<"refusedEmpty" | "refusedWithDays">
}

const classify = (collectorId: string, sampled: LiveSample.Sampled, tallies: Tallies) =>
  Effect.gen(function*() {
    const calendar = yield* Calendar.Calendar
    const today = yield* PlainDate.today()
    const at = yield* calendar.resolve(sampled.input)
    if (at.collector.id !== collectorId) return "elsewhere" satisfies Outcome
    const pickups = yield* calendar.pickups(at, { from: today, to: PlainDate.addDays(today, 400) })
    // Every day and stream the website shows, and no other.
    const shown = Arr.dedupe(Arr.map(pickups, (p) => `${p.date}|${PickupType.key(p.type)}`))
    const published = yield* publishedDays(collectorId, sampled.input)
    if (published.refused) tallies.refused.push(shown.length === 0 ? "refusedEmpty" : "refusedWithDays")
    tallies.fidelity.push(CoreTesting.compareDays(published.days, shown))
    tallies.seen.push(...Arr.map(Arr.filter(pickups, (p) => PickupType.PickupType.guards.Unknown(p.type)), (p) => PickupType.key(p.type)))
    const regular = Arr.filter(pickups, (p) => !Arr.contains(NOT_REGULAR, PickupType.key(p.type)) && !PickupType.PickupType.guards.Unknown(p.type))
    if (regular.length === 0) {
      if (!sampled.hasSuffix) return "noSchedulePlain" satisfies Outcome
      // A unit with some day ahead (often only the tree round) is one DeAfvalApp knows: found, as decided.
      if (pickups.length > 0) return "noScheduleSuffix" satisfies Outcome
      // A unit with no day at all must not be shown while its bare number has days ahead (the SDK calls it "not found").
      const bare = yield* rawDayCount({ postCode: sampled.input.postCode, houseNumber: sampled.input.houseNumber, extension: "" })
      const ahead = Arr.some(bare.days, (d) => `${d.slice(6)}-${d.slice(3, 5)}-${d.slice(0, 2)}` >= today)
      tallies.bare.push(ahead ? "bareHasDays" : "bareEmpty")
      return "noScheduleSuffix" satisfies Outcome
    }
    // In December, next year must be published: a pickup after January. The rest of the year the
    // calendar must still run ahead (a pickup more than two weeks out).
    // A dated switch moves the bar to this collector's own window in the municipality (see `reach`).
    const reach = CoreTesting.reach(today, CoreTesting.windowAt(calendar.collectors, at))
    return (Arr.some(regular, (p) => p.date > reach) ? "nextYear" : "thisYearOnly") satisfies Outcome
  }).pipe(
    Effect.catch((error): Effect.Effect<Outcome> => {
      if (typeof error !== "object" || error === null || !("_tag" in error)) return Effect.succeed("failed:untagged" satisfies Outcome)
      // Our own fixed wording, never response content: safe to count.
      if (error._tag === "CollectorUnavailable" && "detail" in error) return Effect.succeed(`failed:${String(error.detail)}` satisfies Outcome)
      if (error._tag === "OracleError" && "what" in error) return Effect.succeed(`failed:oracle ${String(error.what)}` satisfies Outcome)
      const missed: Outcome = sampled.hasSuffix || error._tag === "AmbiguousAddress" ? "missedSuffix" : "missedPlain"
      const failed: Outcome = `failed:${String(error._tag)}`
      return Effect.succeed(error._tag === "AddressNotFound" || error._tag === "AmbiguousAddress" ? missed : failed)
    })
  )

/** An error reduced to its tag: a request in it would print the address. */
const tagOnly = (error: unknown): string =>
  typeof error === "object" && error !== null && "_tag" in error ? String(error._tag) : "error"

const count = (outcomes: ReadonlyArray<Outcome>, outcome: Outcome) => Arr.filter(outcomes, (o) => o === outcome).length

/** Each address opens a session on DeAfvalApp's site; one at a time, with a pause. */
const PACE = "3 seconds"

/** Asks about `samples` random addresses in an area, one at a time; returns counts only. */
const sample = (collectorId: string, area: LiveSample.Area, samples: number) =>
  Effect.gen(function*() {
    const tallies: Tallies = { seen: [], fidelity: [], bare: [], refused: [] }
    const sampled = yield* LiveSample.randomAddresses(area, samples)
    const outcomes = yield* Effect.forEach(sampled, (s) =>
      CoreTesting.retryFailedOnce(classify(collectorId, s, tallies)).pipe(Effect.tap(() => Effect.sleep(PACE))))
    return {
      tried: outcomes.length,
      withSuffix: Arr.filter(sampled, (x) => x.hasSuffix).length,
      nextYear: count(outcomes, "nextYear"),
      thisYearOnly: count(outcomes, "thisYearOnly"),
      noSchedule: count(outcomes, "noSchedulePlain") + count(outcomes, "noScheduleSuffix"),
      noSchedulePlain: count(outcomes, "noSchedulePlain"),
      noScheduleSuffix: count(outcomes, "noScheduleSuffix"),
      noScheduleSuffixBareHasDays: Arr.filter(tallies.bare, (b) => b === "bareHasDays").length,
      refusedBySite: tallies.refused.length,
      elsewhere: count(outcomes, "elsewhere"),
      missedPlain: count(outcomes, "missedPlain"),
      missedSuffix: count(outcomes, "missedSuffix"),
      failed: Arr.filter(outcomes, (o) => o.startsWith("failed:")),
      flaky: Arr.filter(outcomes, (o) => o.startsWith("flaky:")),
      unknownTypes: Arr.dedupe(tallies.seen),
      sameDaysAsPublished: Arr.filter(tallies.fidelity, (f) => f === "same").length,
      differentDays: Arr.filter(tallies.fidelity, (f) => f !== "same")
    }
  })

const SAMPLES = Number(process.env["KLIKO_LIVE_SAMPLES"] ?? "4")
const timeoutFor = (samples: number) => 120_000 + samples * 20_000
/** A recheck's own bound, beside the first sample's `timeoutFor(SAMPLES)`. */
const RECHECK_LIMIT = LiveSample.recheckLimit(10_000)

/** Counts only: one JSON line per municipality or stratum, for VERIFICATION.md and the nightly summary. */
const report = LiveSample.report

type Tally = Effect.Success<ReturnType<typeof sample>>

/** Every rule but the 1 in 30, which `nextYearVerdict` judges: these fail at once, on the first sample and on a recheck. */
const strict = (tally: Tally) => {
  assert.deepStrictEqual(tally.failed, [], "no lookup failed")
  assert.deepStrictEqual(tally.differentDays, [], "Kliko shows exactly the days and streams DeAfvalApp's website shows")
  assert.strictEqual(tally.elsewhere, 0, "no address resolves at another collector")
  assert.isAbove(tally.nextYear, 0, "random addresses here resolve with next year's pickups")
  // A unit without days whose bare number has them may be one DeAfvalApp spells differently: look at it.
  assert.strictEqual(tally.noScheduleSuffixBareHasDays, 0, "no letter or addition without days whose bare number has them")
  assert.deepStrictEqual(Arr.difference(tally.unknownTypes, KNOWN_UNMAPPED), [], "every code DeAfvalApp lists is mapped or known")
}

/**
 * Samples an area, reports and judges it, and rechecks it at 30 fresh homes when it breaks only
 * 1 in 30: a line of counts per sample, the recheck's flagged.
 */
const proven = (collector: string, area: LiveSample.Area, line: Record<string, unknown>) =>
  Effect.gen(function*() {
    const samples = yield* LiveSample.samplesWanted
    const tally = yield* sample(collector, area, samples).pipe(Effect.timeout(timeoutFor(SAMPLES)))
    report({ ...line, ...tally })
    strict(tally)
    // The owner's decision (13 December 2026): at most 1 in 30, as for MijnAfvalwijzer; 1 of 294 in the main run (see VERIFICATION.md).
    // A nightly sample that breaks it is rechecked at 30 fresh homes and judged on those alone (14 December 2026).
    const first = LiveSample.nextYearVerdict({ asked: samples, ...tally }, "first")
    if (first !== "recheck") return assert.strictEqual(first, "pass", LiveSample.verdictMessage(first))
    // Its own bound: 10 s an address (forced once: 60 addresses in 288 s).
    const recheck = yield* LiveSample.recheckSample((n) => sample(collector, area, n)).pipe(Effect.timeout(RECHECK_LIMIT))
    report({ ...line, recheck: true, ...recheck })
    strict(recheck)
    const verdict = LiveSample.nextYearVerdict({ asked: LiveSample.RECHECK_DRAWS, ...recheck }, "recheck")
    assert.strictEqual(verdict, "pass", LiveSample.verdictMessage(verdict))
  })

const served = Arr.flatMap(Registry.entries, (entry) => Arr.map(entry.served, (municipality) => ({ collector: entry.id, municipality })))

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: every served municipality", () => {
  it.live.each(served)("$collector: $municipality.name", ({ collector, municipality }) =>
    proven(collector, { code: municipality.code }, { entry: collector, code: municipality.code }).pipe(Effect.provide(stack)),
    timeoutFor(SAMPLES) + RECHECK_LIMIT + 10_000)
})

/**
 * Strata: Helmond's pilot districts (residual waste four-weekly in 2027, PDOK's district names) and
 * the main towns of Land van Cuijk's former municipalities (Boxmeer, Cuijk, Grave, Mill en Sint
 * Hubert, Sint Anthonis), each with its own calendar history.
 */
const STRATA = [
  { collector: "helmond", code: "0794", name: "Dierdonk", filter: `wijknaam:"Wijk 19 Dierdonk"` },
  { collector: "helmond", code: "0794", name: "'t Hout", filter: `wijknaam:"Wijk 13 't Hout"` },
  { collector: "landvancuijk", code: "1982", name: "Boxmeer", filter: `woonplaatsnaam:"Boxmeer"` },
  { collector: "landvancuijk", code: "1982", name: "Cuijk", filter: `woonplaatsnaam:"Cuijk"` },
  { collector: "landvancuijk", code: "1982", name: "Grave", filter: `woonplaatsnaam:"Grave"` },
  { collector: "landvancuijk", code: "1982", name: "Mill", filter: `woonplaatsnaam:"Mill"` },
  { collector: "landvancuijk", code: "1982", name: "Sint Anthonis", filter: `woonplaatsnaam:"Sint Anthonis"` }
]

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: strata", () => {
  it.live.each(STRATA)("$collector: $name", ({ collector, code, name, filter }) =>
    proven(collector, { code, filter }, { entry: collector, code, stratum: name }).pipe(Effect.provide(stack)),
    timeoutFor(SAMPLES) + RECHECK_LIMIT + 10_000)
})

/** The first year Maashorst's calendar lacks (December 2026: it lists 2026, and one GFT day in January 2027). */
const MAASHORST_MISSING_YEAR = 2027
/** After this day Maashorst's current calendar has no days left (its last is one GFT day in January). */
const MAASHORST_RUNS_OUT = `${MAASHORST_MISSING_YEAR}-01-31`

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: left out, and neighbours", () => {
  it.live("Maashorst: not due until DeAfvalApp lists its next calendar", () =>
    Effect.gen(function*() {
      const days = (s: LiveSample.Sampled) =>
        rawDayCount({ postCode: s.input.postCode, houseNumber: s.input.houseNumber, extension: `${s.input.houseLetter}${s.input.addition}` })
      const counts = yield* PublicationWatch.probe({
        area: { code: "1991" },
        homes: 4,
        pace: "2 seconds",
        probe: (s) =>
          // Published means to its end, as the SDK reads it: a day in December. A run-over day in January is not.
          // An empty answer is DeAfvalApp's "unknown address" too: on its own, nothing to judge.
          Effect.map(days(s), (r): PublicationWatch.Judgement =>
            Arr.some(r.days, (d) => d.slice(3) === `12-${MAASHORST_MISSING_YEAR}`) ? "published" : r.days.length > 0 ? "notYet" : "unjudged")
      })
      // Once Maashorst's current calendar has run out (its last day is in January), every home answers empty.
      // From then on an empty answer is judged, but only beside a control: DeAfvalApp lists days for a Helmond home.
      const runOut = (yield* PlainDate.today()) > MAASHORST_RUNS_OUT
      const control = runOut
        ? yield* PublicationWatch.probe({
          area: { code: "0794" },
          homes: 2,
          pace: "2 seconds",
          probe: (s) => Effect.map(days(s), (r): PublicationWatch.Judgement => r.days.length > 0 ? "notYet" : "unjudged")
        })
        : undefined
      const judged = control !== undefined && PublicationWatch.verdict(control) === "notYet"
        ? { ...counts, notYet: counts.notYet + counts.unjudged, unjudged: 0 }
        : counts
      const verdict = PublicationWatch.verdict(judged)
      PublicationWatch.report({ watch: `Maashorst ${MAASHORST_MISSING_YEAR}`, code: "1991", counts: judged, verdict })
      assert.strictEqual(
        verdict,
        "notYet",
        PublicationWatch.message(verdict, judged, `Maashorst now lists ${MAASHORST_MISSING_YEAR} in DeAfvalApp. Prove it with this test and serve it (see .github/live-check.md)`)
      )
    }).pipe(Effect.provide(http)), 120_000)

  /** Neighbours on other platforms: DeAfvalApp's data service lists nothing for them. */
  const NEIGHBOURS = [{ code: "1652", name: "Gemert-Bakel" }, { code: "1771", name: "Geldrop-Mierlo" }]

  it.live.each(NEIGHBOURS)("$name is not DeAfvalApp's", ({ code }) =>
    Effect.gen(function*() {
      const counts = yield* Effect.forEach(Arr.makeBy(4, () => code), (c) =>
        LiveSample.someAddress({ code: c }).pipe(
          Effect.flatMap((s) => rawDayCount({ postCode: s.input.postCode, houseNumber: s.input.houseNumber, extension: `${s.input.houseLetter}${s.input.addition}` })),
          Effect.map((r) => r.days.length),
          Effect.mapError(tagOnly),
          Effect.tap(() => Effect.sleep("2 seconds"))
        ))
      assert.deepStrictEqual(counts, [0, 0, 0, 0])
    }).pipe(Effect.provide(http)), 90_000)
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: addresses that do not exist", () => {
  it.live("a house number and a unit the register does not list are AddressNotFound, though DeAfvalApp may answer for the unit", () =>
    Effect.gen(function*() {
      const [helmond] = Registry.entries
      const collector = toCollector(helmond, yield* DeAfvalApp)
      const sampled = yield* LiveSample.someAddress({ code: "0794" }).pipe( Effect.mapError(tagOnly))
      const outcomes = yield* Effect.forEach([{ houseNumber: "99999" }, { houseNumber: sampled.input.houseNumber, addition: "ZZ9" }], (input) =>
        Effect.orDie(Address.toQuery({ postCode: sampled.input.postCode, ...input })).pipe(
          Effect.flatMap(collector.findAddresses),
          Effect.map(() => "found"),
          Effect.catch((e) => Effect.succeed(tagOnly(e)))
        ))
      assert.deepStrictEqual(outcomes, ["AddressNotFound", "AddressNotFound"])
    }).pipe(Effect.provide(Layer.merge(sdk, http))), 30_000)
})
