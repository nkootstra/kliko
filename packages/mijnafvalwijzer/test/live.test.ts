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
import { appendFileSync } from "node:fs"
import { Address, Calendar, PickupType, PlainDate, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import { Pdok } from "@kliko/pdok"
import * as Arr from "effect/Array"
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Random from "effect/Random"
import * as Schema from "effect/Schema"
import { collectorsFor, MawPickupType, MijnAfvalwijzer, MijnAfvalwijzerConfig, Page, Registry } from "../src/index.ts"

const http = FetchHttpClient.layer
const sdk = MijnAfvalwijzer.layer.pipe(Layer.provide(http))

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

const AddressDocs = Schema.Struct({
  response: Schema.Struct({
    numFound: Schema.Number,
    docs: Schema.Array(Schema.Struct({
      postcode: Schema.optionalKey(Schema.String),
      huisnummer: Schema.optionalKey(Schema.Number),
      huisletter: Schema.optionalKey(Schema.String),
      huisnummertoevoeging: Schema.optionalKey(Schema.String)
    }))
  })
})

const addressSearch = (code: string, rows: number, start: number) =>
  HttpClientRequest.get(Pdok.BASE_URL).pipe(
    HttpClientRequest.setUrlParams({
      q: "*",
      fq: ["type:adres", `gemeentecode:${code}`],
      fl: "postcode,huisnummer,huisletter,huisnummertoevoeging",
      rows: String(rows),
      start: String(start)
    })
  )

interface Sampled {
  readonly input: Address.AddressInput
  /** Whether the address has a house letter or addition: counted apart, never printed. */
  readonly hasSuffix: boolean
}

/** One random address in the municipality, from PDOK. PDOK pages stop at 10,000. */
const randomAddress = (code: string): Effect.Effect<Option.Option<Sampled>, unknown, HttpClient.HttpClient> =>
  Effect.gen(function*() {
    const client = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk)
    const read = (request: HttpClientRequest.HttpClientRequest) =>
      Effect.flatMap(client.execute(request), HttpClientResponse.schemaBodyJson(AddressDocs))
    const total = (yield* read(addressSearch(code, 0, 0))).response.numFound
    const start = yield* Random.nextIntBetween(0, Math.min(total, 10_000))
    const [doc] = (yield* read(addressSearch(code, 1, start))).response.docs
    if (doc?.postcode === undefined || doc.huisnummer === undefined) return Option.none()
    return Option.some({
      input: {
        postCode: doc.postcode,
        houseNumber: doc.huisnummer,
        houseLetter: doc.huisletter ?? "",
        addition: doc.huisnummertoevoeging ?? ""
      },
      hasSuffix: doc.huisletter !== undefined || doc.huisnummertoevoeging !== undefined
    })
  })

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
  "keukenafval|VET-goed", // Meppel: the guide lists what, not how
  "takken|Tuinafval", // Roerdalen: the guide lists what, not how
  "grofvuil|Grofvuil", // Zoeterwoude: brought, or collected after booking
  "tuinafval|Grof Tuinafval", // Zoeterwoude: collected only after registering
  "reinigencontainers|Bladafval", // Zoeterwoude: collected only after registering
  "papiercont|Papiercontainer", // Leudal: no guide entry
  "restgft|GFE" // no guide entry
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

const classify = (
  deployment: Registry.Entry,
  sampled: Sampled,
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
    const year = Number(today.slice(0, 4))
    const reach = today.slice(5) >= "12-01" ? `${year + 1}-01-31` : PlainDate.addDays(today, 14)
    if (Arr.some(regular, (p) => p.date > reach)) return "nextYear" satisfies Outcome
    // Which bins a short calendar has (type keys only): tells a real gap from a stray round.
    shortTypes.push(...Arr.map(regular, (p) => PickupType.key(p.type)))
    return "thisYearOnly" satisfies Outcome
  }).pipe(
    Effect.catch((error): Effect.Effect<Outcome> => {
      // Our own fixed wording, never page content: safe to count.
      if (error._tag === "CollectorUnavailable") return Effect.succeed(`failed:${error.detail}` satisfies Outcome)
      const missed: Outcome = sampled.hasSuffix || error._tag === "AmbiguousAddress" ? "missedSuffix" : "missedPlain"
      const failed: Outcome = `failed:${error._tag}`
      return Effect.succeed(error._tag === "AddressNotFound" || error._tag === "AmbiguousAddress" ? missed : failed)
    })
  )

const count = (outcomes: ReadonlyArray<Outcome>, outcome: Outcome) => Arr.filter(outcomes, (o) => o === outcome).length

/** Asks about `samples` random addresses in a municipality; returns counts only. */
const sample = (deployment: Registry.Entry, code: string, samples: number) =>
  Effect.gen(function*() {
    const seen: Array<string> = []
    const sampled = yield* Effect.forEach(Arr.makeBy(samples, () => code), (c) =>
      randomAddress(c).pipe(Effect.orElseSucceed(() => Option.none<Sampled>())))
    const fidelity: Array<string> = []
    const shortTypes: Array<string> = []
    const outcomes = yield* Effect.forEach(Arr.getSomes(sampled), (s) => CoreTesting.retryFailedOnce(classify(deployment, s, seen, fidelity, shortTypes)), { concurrency: 2 })
    return {
      tried: outcomes.length,
      withSuffix: Arr.filter(Arr.getSomes(sampled), (x) => x.hasSuffix).length,
      nextYear: count(outcomes, "nextYear"),
      thisYearOnly: count(outcomes, "thisYearOnly"),
      noSchedule: count(outcomes, "noSchedule"),
      elsewhere: count(outcomes, "elsewhere"),
      missedPlain: count(outcomes, "missedPlain"),
      missedSuffix: count(outcomes, "missedSuffix"),
      failed: Arr.filter(outcomes, (o) => o.startsWith("failed:")),
      flaky: Arr.filter(outcomes, (o) => o.startsWith("flaky:")),
      unknownPairs: Arr.dedupe(seen),
      thisYearOnlyTypes: Arr.dedupe(shortTypes),
      sameDaysAsPublished: Arr.filter(fidelity, (f) => f === "same").length,
      differentDays: Arr.filter(fidelity, (f) => f !== "same")
    }
  })

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: every served municipality", () => {
  const cases = Arr.flatMap(entries, (entry) => Arr.map(entry.served, (m) => [entry, m] as const))

  it.live.each(cases)("%s: %s", ([deployment, municipality]) =>
    Effect.gen(function*() {
      const samples = yield* Config.Int("KLIKO_LIVE_SAMPLES").pipe(Config.withDefault(4))
      const tally = yield* sample(deployment, municipality.code, samples)
      // Counts only: one JSON line per municipality, for VERIFICATION.md.
      const report = process.env["KLIKO_LIVE_REPORT"]
      if (report !== undefined) {
        appendFileSync(report, `${JSON.stringify({ entry: deployment.id, code: municipality.code, ...tally })}\n`)
      }
      assert.deepStrictEqual(tally.failed, [], "no lookup failed")
      assert.deepStrictEqual(tally.differentDays, [], "Kliko shows exactly the days the page shows")
      assert.deepStrictEqual(Arr.difference(tally.unknownPairs, KNOWN_UNMAPPED), [], "every dated type is mapped or known")
      assert.isAbove(tally.nextYear, 0, "random addresses here resolve with next year's pickups")
      // MijnAfvalwijzer leaves the odd household without next year's calendar in December
      // (about 1 in 200 across the platform). The rule here, agreed for this platform: at most
      // 1 in 30 sampled homes with a calendar may lack next year (see VERIFICATION.md).
      assert.isAtMost(tally.thisYearOnly * 30, tally.nextYear + tally.thisYearOnly, "next year is published for nearly every home")
    }).pipe(Effect.provide(stack)), 180_000)
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: excluded municipalities", () => {
  const servedCodes = Arr.flatMap(entries, (e) => Arr.map(e.served, (m) => m.code))
  const cases = Arr.flatMap(Registry.entries, (entry) => Arr.map(entry.excluded, (e) => [entry, e.municipality] as const))

  it.live.each(cases)("%s: %s never reaches the entry that leaves it out", ([entry, municipality]) =>
    Effect.gen(function*() {
      const calendar = yield* Calendar.Calendar
      // PDOK sometimes returns no address for a random offset: draw again rather than fail.
      const sampled = yield* randomAddress(municipality.code).pipe(Effect.flatMap(Effect.fromOption), Effect.retry({ times: 3 }))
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
      const sampled = yield* randomAddress(code).pipe(Effect.flatMap(Effect.fromOption), Effect.retry({ times: 3 }))
      // No real address has the addition ZZ9: the site must not answer for it.
      const query = yield* Effect.orDie(Address.toQuery({ postCode: sampled.input.postCode, houseNumber: sampled.input.houseNumber, addition: "ZZ9" }))
      const outcome = yield* api.findAddresses(query).pipe(Effect.map(() => "found"), Effect.catch((e) => Effect.succeed(e._tag)))
      assert.strictEqual(outcome, "AddressNotFound")
    }).pipe(Effect.provide(Layer.merge(sdk, http))), 30_000)
})
