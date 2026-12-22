/**
 * Contract test against the real site: the proof behind the registry, and the
 * canary for upstream drift. Skipped unless `KLIKO_LIVE=1`.
 *
 * For every served municipality it picks random addresses from PDOK at run
 * time and asks the full stack (PDOK locator, the MijnAfvalwijzer collectors)
 * about them. Addresses are never written down or logged: only counts are,
 * and the collector's own labels for types no rule covers (a label such as
 * "Grofvuil" is the collector's, not the resident's).
 *
 *   KLIKO_LIVE=1 bun run test
 *   KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=8 bun run test               # more addresses per municipality
 *   KLIKO_LIVE=1 KLIKO_LIVE_REPORT=/tmp/maw.jsonl ...             # counts per municipality, one JSON line each
 *   KLIKO_LIVE=1 KLIKO_LIVE_CODES=0014,0758 ...                   # also survey these CBS codes (candidates)
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Calendar, PickupType, PlainDate, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import { Pdok } from "@kliko/pdok"
import { LiveOutcome, LiveSample, PublicationWatch } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Schema from "effect/Schema"
import { pendingRechecks, recheckDue } from "./rechecks.ts"
import { type PathAnswer, siteVerdict, suffixForms } from "./oracle.ts"
import { collectorsFor, MawPickupType, MijnAfvalwijzer, MijnAfvalwijzerConfig, Page, Registry } from "../src/index.ts"

const http = FetchHttpClient.layer
const sdk = MijnAfvalwijzer.layer.pipe(Layer.provide(Pdok.layerRegister()), Layer.provide(http))

/** Candidates to survey, as one served entry each, so the same stack answers for them. */
const candidates: ReadonlyArray<Registry.Entry> = Arr.map(
  Arr.filter((process.env["KLIKO_LIVE_CODES"] ?? "").split(","), (code) => /^\d{4}$/.test(code)),
  (code) =>
    Schema.decodeSync(Registry.Entry)({
      ...Arr.headNonEmpty(Registry.entries),
      id: `candidate${code.replace(/\d/g, (d) => "abcdefghij"[Number(d)] ?? "")}`,
      name: `Candidate ${code}`,
      served: [{ code, name: code }],
      types: {}
    })
)
const entries: Arr.NonEmptyReadonlyArray<Registry.Entry> = Arr.appendAll(Registry.entries, candidates)
const stack = Calendar.layer(collectorsFor(entries)).pipe(
  Layer.provide(ResponseCache.layerNone),
  Layer.provide(Pdok.layer().pipe(Layer.provide(http))),
  Layer.provideMerge(sdk),
  Layer.provideMerge(http)
)

/**
 * What happened to one address, as a tag. Errors are reduced to their tag
 * here, so an assertion failure can never print the address they carry.
 */
type Outcome =
  | "nextYear" // resolved here; regular pickups after January next year
  | "thisYearOnly" // resolved here; pickups, but none next calendar year
  | "noSchedule" // resolved here; no regular bin pickups (no kerbside collection)
  | "elsewhere" // resolved at another collector
  | "missedPlain" // not found, no letter or addition
  | "missedSuffix" // not found or ambiguous, with a letter or addition
  | "notListed" // a real address the calendar does not list (Rotterdam), and the site's own answer agrees
  | "notListedButShown" // NotListed, yet the site shows a calendar for it: a bug
  | `failed:${string}` // anything else, by error tag, twice in a row
  | `flaky:${string}` // failed once, then answered: reported, not failing

const NOT_REGULAR: ReadonlyArray<string> = ["TREE", "BRANCHES", "TEXTILE", "MOBILE_DROP_OFF"]

/**
 * Dated types seen live and left unmapped on purpose, each after reading the page's own waste guide
 * (checked 2026-12-12). Kliko shows them as "check with your collector", never as a bin. Anything new
 * fails the check until it is mapped from that text or added here with the reason.
 */
const KNOWN_UNMAPPED: ReadonlyArray<string> = [
  "kca|Klein chemisch afval", // Leudal, Maasgouw, Roerdalen: the guide lists what, not how; Oldambt: a depot
  "metaal|Metaal", // Horst aan de Maas: a bring point in some villages, a door-to-door round in others
  "metaal|Oud IJzer", // Maasgouw: the guide lists what, not how
  "blik|Oud ijzer", // Roerdalen: the guide lists what, not how
  "keukenafval|GFT buitengebied (afroep)", // Meierijstad: emptied only on request
  // Meierijstad, new in December 2026 (checked 2026-12-15): the page's waste guide has no entry for
  // "Spullen stroom" or "Tuinafval", and its "Luier- en incontinentiemateriaal" entry describes
  // bring-in containers only, so none says how the dated round works.
  "dhm|Spullen stroom",
  "luiers|Luier- en incontinentiemateriaal",
  "tuinafval|Tuinafval",
  "keukenafval|VET-goed", // Meppel: the guide lists what, not how
  "takken|Tuinafval", // Roerdalen: the guide lists what, not how
  "grofvuil|Grofvuil", // Zoeterwoude: brought, or collected after booking
  "takken|Takkenroute", // Midden-Groningen: on request, for a fee (Uitvoeringsbesluit, article 13)
  "tuinafval|Grof Tuinafval", // Zoeterwoude: collected only after registering
  "reinigencontainers|Bladafval", // Zoeterwoude: collected only after registering
  "papiercont|Papiercontainer", // Leudal: no guide entry
  "restgft|GFE", // no guide entry
  "gkbp|Oud ijzer", // Beesel: at the door once a year in some villages, after registering elsewhere, brought in October
  // Waalwijk, new in December 2026 (checked 2026-12-21 in the page's own waste guide, its "Medisch afval" entry): an extra
  // container granted only on written request with a doctor's statement, for households with much medical waste (home
  // dialysis, stoma care); incontinence material goes to a nappy container. No type matches, and most homes have no such
  // container, so it is never shown as a bin.
  "md|Medisch afval"
]

/**
 * The `code|label` pairs on an address's page that no rule covers. The id is
 * the page path; the page is read again here (test only) because the
 * calendar keeps the label, not the code.
 */
const unknownPairs = (entry: Registry.Entry, html: string) =>
  Schema.decodeEffect(Page.PageFromHtml)(html).pipe(
    Effect.map((page) =>
      Arr.dedupe(Arr.flatMap(page.entries, (e) =>
        Option.match(MawPickupType.fromEntry(e, entry.types), {
          onNone: () => [],
          onSome: (type) => PickupType.PickupType.guards.Unknown(type) ? [`${e.code}|${e.label}`] : []
        })))
    ),
    Effect.orElseSucceed((): ReadonlyArray<string> => [])
  )

const MONTH_NUMBER: Readonly<Record<string, string>> = {
  januari: "01", februari: "02", maart: "03", april: "04", mei: "05", juni: "06",
  juli: "07", augustus: "08", september: "09", oktober: "10", november: "11", december: "12"
}

const unescape = (text: string) => text.replace(/&amp;/g, "&").replace(/&#0?39;/g, "'").replace(/&quot;/g, "\"")

/**
 * The oracle: every day the page shows, read from its month sections (`id="january-2027"`), a
 * different part of the page from the year lists the SDK parses, with plain regular expressions and
 * nothing of the SDK's. Entries the registry says are no collection are left out. Kliko must show
 * exactly these days.
 */
const pageDays = (entry: Registry.Entry, html: string, from: string, to: string): ReadonlyArray<string> => {
  const sections = html.split(/<div id="[a-z]+-(?=\d{4}")/).slice(1)
  const days = Arr.flatMap(sections, (section) => {
    const year = section.slice(0, 4)
    const items = [...section.matchAll(/href="#waste-([^"]*)"[^>]*?title="([^"]*)"[\s\S]*?class="span-line-break">\s*[a-z]+\s+(\d{1,2})\s+([a-z]+)\s*</g)]
    return Arr.flatMap(items, ([, code = "", label = "", day = "", month = ""]) => {
      const skipped = Option.getOrUndefined(MawPickupType.ruleFor({ code, label: unescape(label) }, entry.types)) === "SKIP"
      const number = MONTH_NUMBER[month]
      return skipped || number === undefined ? [] : [`${year}-${number}-${day.padStart(2, "0")}`]
    })
  })
  return Arr.dedupe(Arr.sort(Arr.filter(days, (d) => d >= from && d <= to), Order.String))
}

/** The site's answer for one path, without the SDK and without following a redirect. Fixed words only. */
const pathAnswer = (path: string) =>
  Effect.gen(function*() {
    const response = yield* (yield* HttpClient.HttpClient).execute(HttpClientRequest.get(`${MijnAfvalwijzerConfig.HOST}${path}`)).pipe(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" })
    )
    const location = response.headers["location"] ?? ""
    const answer: PathAnswer = response.status >= 300 && response.status < 400 && /\/error\/?$/.test(location)
      ? "unknown"
      : response.status === 200
      ? "page"
      : `status ${response.status}`
    return answer
  })

/**
 * The oracle for `NotListed`: the site's own answer for the address, asked
 * here without the SDK, under every spelling of its letter and addition, one
 * at a time. `page` when any spelling has a calendar page. `unknown` only when
 * the site sends its own spelling (the first) to its "unknown address" page
 * and every other one there too or to a 404 (a path it does not route, which
 * is no calendar either); else the first other status. Fixed words only,
 * never the address or the response.
 */
const siteAnswer = (input: LiveSample.Sampled["input"]) =>
  Effect.gen(function*() {
    const postCode = input.postCode.replace(/\s/g, "").toUpperCase()
    const base = `/nl/${postCode}/${String(input.houseNumber).trim()}/`
    const answers = yield* Effect.forEach(
      suffixForms(input.houseLetter ?? "", input.addition ?? ""),
      (form) => pathAnswer(`${base}${encodeURIComponent(form)}`)
    )
    return siteVerdict(answers)
  })

const classify = (
  deployment: Registry.Entry,
  sampled: LiveSample.Sampled,
  seen: Array<string>,
  fidelity: Array<string>,
  shortTypes: Array<string>
) =>
  Effect.gen(function*() {
    const calendar = yield* Calendar.Calendar
    const today = yield* PlainDate.today()
    const at = yield* calendar.resolve(sampled.input)
    if (at.collector.id !== deployment.id) return "elsewhere" satisfies Outcome
    const to = PlainDate.addDays(today, 400)
    const pickups = yield* calendar.pickups(at, { from: today, to })
    // The page is read again here (test only): for the codes no rule covers, and as the oracle.
    const client = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk)
    const html = yield* Effect.flatMap(client.get(`${MijnAfvalwijzerConfig.HOST}${at.address.id}`), (r) => r.text)
    seen.push(...(yield* unknownPairs(deployment, html)))
    // Every day the page shows, and no other.
    const shown = Arr.dedupe(Arr.sort(Arr.map(pickups, (p) => p.date), Order.String))
    fidelity.push(CoreTesting.compareDays(pageDays(deployment, html, today, to), shown))
    // Only regular bins count: an address whose only entries are a Christmas tree or branch round,
    // a textile run or a mobile drop-off truck has no kerbside collection of its own.
    // An Unknown type is never proof of a collection: only mapped bins count.
    const regular = Arr.filter(pickups, (p) =>
      !Arr.contains(NOT_REGULAR, PickupType.key(p.type)) && !PickupType.PickupType.guards.Unknown(p.type))
    if (regular.length === 0) return "noSchedule" satisfies Outcome
    // A page that shows only the first days of next year proves nothing: next year counts as
    // published only with a pickup after January.
    // In December, next year must be published: a pickup after January. The rest of the year the
    // calendar must still run ahead (a pickup more than two weeks out), so January isn't "this year only".
    // A dated switch moves the bar to this collector's own window in the municipality (see `reach`).
    const reach = CoreTesting.reach(today, CoreTesting.windowAt(calendar.collectors, at))
    if (Arr.some(regular, (p) => p.date > reach)) return "nextYear" satisfies Outcome
    // Which bins a short calendar has (type keys only): tells a real gap from a stray round.
    shortTypes.push(...Arr.map(regular, (p) => PickupType.key(p.type)))
    return "thisYearOnly" satisfies Outcome
  }).pipe(
    Effect.catch((error): Effect.Effect<Outcome, never, HttpClient.HttpClient> => {
      // Our own fixed wording, never page content: safe to count.
      if (error._tag === "CollectorUnavailable") return Effect.succeed(LiveOutcome.failed(error) satisfies Outcome)
      // A real address the calendar does not list: only if the site itself does not know it.
      if (error._tag === "NotListed") {
        return siteAnswer(sampled.input).pipe(
          Effect.map((answer): Outcome =>
            answer === "unknown" ? "notListed" : answer === "page" ? "notListedButShown" : `failed:oracle ${answer}`),
          Effect.catch(() => Effect.succeed<Outcome>("failed:oracle unreachable"))
        )
      }
      const missed: Outcome = sampled.hasSuffix || error._tag === "AmbiguousAddress" ? "missedSuffix" : "missedPlain"
      const failed: Outcome = `failed:${error._tag}`
      return Effect.succeed(error._tag === "AddressNotFound" || error._tag === "AmbiguousAddress" ? missed : failed)
    })
  )

const count = (outcomes: ReadonlyArray<Outcome>, outcome: Outcome) => Arr.filter(outcomes, (o) => o === outcome).length

/**
 * `samples` random addresses over the whole municipality. PDOK pages stop at
 * 10,000, so in a larger one (Rotterdam has about 394,000 addresses) a plain
 * draw only ever sees the first 10,000 in PDOK's order. Each draw here first
 * picks one of 256 buckets by the first two hex digits of PDOK's own id (a
 * hash: about 1,500 Rotterdam addresses each, unrelated to place), then an
 * address in it. An empty bucket or a failed draw is drawn again (a fresh
 * bucket each time, up to three times); after that the test fails, so the
 * sample never quietly shrinks.
 */
const spread = (code: string, samples: number) =>
  Effect.forEach(Arr.makeBy(samples, () => code), (c) =>
    Effect.flatMap(LiveSample.draws.nextInt(`${c}|id bucket`, 0, 256), (bucket) =>
      LiveSample.randomAddress({ code: c, filter: `id:adr-${bucket.toString(16).padStart(2, "0")}*` })).pipe(
        Effect.flatMap(Option.match({
          onNone: () => Effect.fail(new LiveSample.SampleFailed({ reason: "NoAddress" })),
          onSome: Effect.succeed
        })),
        Effect.retry({ times: 3 })
      ))

/** Asks about `samples` random addresses in a municipality; returns counts only. */
const sample = (deployment: Registry.Entry, code: string, samples: number) =>
  Effect.gen(function*() {
    const seen: Array<string> = []
    // Where the calendar lists some addresses only, the share listed is the point: draw over the whole municipality.
    const partial = Arr.some(deployment.unlisted ?? [], (u) => u.municipality.code === code)
    const sampled = yield* (partial ? spread(code, samples) : LiveSample.randomAddresses({ code }, samples))
    const fidelity: Array<string> = []
    const shortTypes: Array<string> = []
    // A partial entry asks up to about eight requests per address (the draw, the page, the register, every spelling):
    // one address at a time, with a pause after each, keeps it near one request a second.
    const outcomes = yield* Effect.forEach(
      sampled,
      (s) => {
        const classified = CoreTesting.retryFailedOnce(classify(deployment, s, seen, fidelity, shortTypes))
        return partial ? Effect.tap(classified, () => Effect.sleep(PARTIAL_PACE)) : classified
      },
      { concurrency: partial ? 1 : 2 }
    )
    return {
      tried: outcomes.length,
      withSuffix: Arr.filter(sampled, (x) => x.hasSuffix).length,
      nextYear: count(outcomes, "nextYear"),
      thisYearOnly: count(outcomes, "thisYearOnly"),
      noSchedule: count(outcomes, "noSchedule"),
      elsewhere: count(outcomes, "elsewhere"),
      missedPlain: count(outcomes, "missedPlain"),
      missedSuffix: count(outcomes, "missedSuffix"),
      notListed: count(outcomes, "notListed"),
      notListedButShown: count(outcomes, "notListedButShown"),
      failed: Arr.filter(outcomes, (o) => o.startsWith("failed:")),
      flaky: Arr.filter(outcomes, (o) => o.startsWith("flaky:")),
      unknownPairs: Arr.dedupe(seen),
      thisYearOnlyTypes: Arr.dedupe(shortTypes),
      sameDaysAsPublished: Arr.filter(fidelity, (f) => f === "same").length,
      differentDays: Arr.filter(fidelity, (f) => f !== "same")
    }
  })

type Tally = Effect.Success<ReturnType<typeof sample>>

/** The first sample's time limit, as before the recheck; a recheck gets its own (forced once: 56 addresses in 81 s). */
const FIRST_LIMIT = 180_000

/** The pause after each address of a partial entry, and the time each address gets in its limits (paced, sequential). */
const PARTIAL_PACE = "4 seconds"
const PARTIAL_PER_ADDRESS = 10_000

/**
 * Where the calendar lists some addresses only, a recheck draws this many
 * times the usual addresses per round, so its rounds (at most 3 x 60 = 180
 * addresses) reach 30 homes with a calendar: Rotterdam's four proof runs had
 * one in about three (42 in 119).
 */
const PARTIAL_DRAW_FACTOR = 2
/** The usual recheck's limit (5 s an address drawn); a partial entry's is scaled with its draws. */
const RECHECK_LIMIT = LiveSample.recheckLimit(5_000)

/** Every rule but the 1 in 30, which `nextYearVerdict` judges: these fail at once, on the first sample and on a recheck. */
const strict = (tally: Tally, partial: boolean) => {
  assert.deepStrictEqual(tally.failed, [], "no lookup failed")
  assert.strictEqual(tally.notListedButShown, 0, "NotListed only for an address the site itself does not know")
  if (partial) {
    // Where the calendar lists some addresses only, every sampled address (a real one, from PDOK) either has the
    // page's days or is NotListed: never "not found".
    assert.strictEqual(tally.missedPlain + tally.missedSuffix, 0, "a real address is never not found here")
  } else {
    assert.strictEqual(tally.notListed, 0, "NotListed only where the calendar lists some addresses only")
  }
  assert.deepStrictEqual(tally.differentDays, [], "Kliko shows exactly the days the page shows")
  assert.deepStrictEqual(Arr.difference(tally.unknownPairs, KNOWN_UNMAPPED), [], "every dated type is mapped or known")
  assert.isAbove(tally.nextYear, 0, "random addresses here resolve with next year's pickups")
}

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: dated candidate rechecks", () => {
  const underTest = Arr.flatMap(entries, (entry) => Arr.map(entry.served, (m) => m.code))

  it.live.each(pendingRechecks(underTest))("$name: recheck after $after", ({ name, code, after, survey }) =>
    Effect.gen(function*() {
      const due = recheckDue(after, yield* PlainDate.today())
      PublicationWatch.remind({ watch: `${name} recheck after ${after}`, code, due })
      assert.isFalse(due, `due: survey ${survey} for ${name} (see .github/live-check.md)`)
    }))
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: every served municipality", () => {
  const cases = Arr.flatMap(entries, (entry) => Arr.map(entry.served, (m) => [entry, m] as const))

  it.live.each(cases)("%s: %s", ([deployment, municipality]) =>
    Effect.gen(function*() {
      // Where the calendar lists some addresses only (Rotterdam: about 1 home in 5), 30 at least, so a sample
      // nearly always holds a home with a calendar (none in 30: about 1 night in 400).
      const partial = Arr.some(deployment.unlisted ?? [], (u) => u.municipality.code === municipality.code)
      const samples = Math.max(yield* LiveSample.samplesWanted, partial ? LiveSample.TOLERANCE : 0)
      const tally = yield* sample(deployment, municipality.code, samples).pipe(
        Effect.timeout(partial ? samples * PARTIAL_PER_ADDRESS : FIRST_LIMIT)
      )
      // MijnAfvalwijzer leaves the odd household without next year's calendar in December
      // (about 1 in 200 across the platform). The rule here, agreed for this platform: at most
      // 1 in 30 sampled homes with a calendar may lack next year (see VERIFICATION.md). A nightly
      // sample that breaks it is rechecked at 30 fresh homes and judged on those alone.
      // Counts only: one JSON line per municipality (and one per recheck), for VERIFICATION.md and the nightly summary.
      LiveSample.report({ entry: deployment.id, code: municipality.code, ...tally })
      strict(tally, partial)
      // Where the calendar lists some addresses only, 30 addresses hold far fewer homes with a calendar (about 10 in
      // Rotterdam): recheck-or-fail is decided on those homes, so one home without next year among ten is rechecked,
      // never failed at once, and the recheck draws until it has 30 such homes.
      const homes = tally.nextYear + tally.thisYearOnly
      const first = LiveSample.nextYearVerdict({ asked: partial ? homes : samples, ...tally }, "first")
      if (first !== "recheck") return assert.strictEqual(first, "pass", LiveSample.verdictMessage(first))
      const draws = partial ? PARTIAL_DRAW_FACTOR : 1
      const recheck = yield* LiveSample.recheckSample((n) => sample(deployment, municipality.code, n * draws)).pipe(
        Effect.timeout(partial ? LiveSample.recheckLimit(PARTIAL_PER_ADDRESS) * draws : RECHECK_LIMIT)
      )
      LiveSample.report({ entry: deployment.id, code: municipality.code, recheck: true, ...recheck })
      strict(recheck, partial)
      const verdict = LiveSample.nextYearVerdict({ asked: LiveSample.RECHECK_DRAWS * draws, ...recheck }, "recheck")
      assert.strictEqual(verdict, "pass", LiveSample.verdictMessage(verdict))
    }).pipe(Effect.provide(stack)), Math.max(FIRST_LIMIT + RECHECK_LIMIT, (LiveSample.TOLERANCE + LiveSample.recheckLimit(1) * PARTIAL_DRAW_FACTOR) * PARTIAL_PER_ADDRESS) + 10_000)
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: excluded municipalities", () => {
  const servedCodes = Arr.flatMap(entries, (e) => Arr.map(e.served, (m) => m.code))
  const cases = Arr.flatMap(Registry.entries, (entry) => Arr.map(entry.excluded, (e) => [entry, e.municipality] as const))

  it.live.each(cases)("%s: %s never reaches the entry that leaves it out", ([entry, municipality]) =>
    Effect.gen(function*() {
      const calendar = yield* Calendar.Calendar
      // PDOK sometimes returns no address for a random offset: draw again rather than fail.
      const sampled = yield* LiveSample.someAddress({ code: municipality.code })
      // Reduced to a tag or collector id first: a surprise success would otherwise print the address.
      const outcome = yield* calendar.resolve(sampled.input).pipe(
        Effect.map((at) => `resolved:${at.collector.id}`),
        Effect.catch((error) => Effect.succeed(error._tag))
      )
      assert.notStrictEqual(outcome, `resolved:${entry.id}`)
      if (!Arr.contains(servedCodes, municipality.code)) assert.strictEqual(outcome, "NotCovered")
    }).pipe(Effect.provide(stack)), 60_000)
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: the site's own answers", () => {
  it.live("an unknown address is AddressNotFound", () =>
    Effect.gen(function*() {
      const api = (yield* MijnAfvalwijzer).forEntry(Arr.headNonEmpty(Registry.entries))
      // 0000ZZ cannot exist: Dutch postcodes start at 1000.
      const query = yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" }))
      const error = yield* Effect.flip(api.findAddresses(query))
      assert.strictEqual(error._tag, "AddressNotFound")
    }).pipe(Effect.provide(sdk)), 30_000)

  it.live("a unit that does not exist is not confirmed", () =>
    Effect.gen(function*() {
      const api = (yield* MijnAfvalwijzer).forEntry(Arr.headNonEmpty(Registry.entries))
      const code = "0772" // Eindhoven, served by Cure
      const sampled = yield* LiveSample.someAddress({ code })
      // No real address has the addition ZZ9: the site must not answer for it.
      const query = yield* Effect.orDie(Address.toQuery({ postCode: sampled.input.postCode, houseNumber: sampled.input.houseNumber, addition: "ZZ9" }))
      const outcome = yield* api.findAddresses(query).pipe(Effect.map(() => "found"), Effect.catch((e) => Effect.succeed(e._tag)))
      assert.strictEqual(outcome, "AddressNotFound")
    }).pipe(Effect.provide(Layer.merge(sdk, http))), 30_000)
})
