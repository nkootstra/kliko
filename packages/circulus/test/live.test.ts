/**
 * Contract test against the real site: the proof behind the registry and the
 * canary for upstream drift. Skipped unless `KLIKO_LIVE=1`.
 *
 * For every served municipality it picks random addresses from PDOK at run
 * time and asks the full stack (PDOK locator, the Circulus collector) about
 * them. Addresses are never written down or logged: only counts are, and
 * Circulus's own names for streams no rule covers.
 *
 * The oracle is Circulus's calendar export (`/afvalkalender.ics`), the file
 * its site offers residents to import: another endpoint and another format
 * than the JSON the SDK reads, read here with nothing of the SDK's, in its
 * own session. Every day Kliko shows must be there under the name Circulus
 * gives it, and no other: that checks the code-to-type rules too. Its limit:
 * it is the same collector, not a second source.
 *
 *   KLIKO_LIVE=1 bun run test
 *   KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=8 bun run test              # more addresses per municipality
 *   KLIKO_LIVE=1 KLIKO_LIVE_REPORT=/tmp/circulus.jsonl ...       # counts per municipality, one JSON line each
 */
import { assert, describe, it } from "@effect/vitest"
import { appendFileSync } from "node:fs"
import { Address, Calendar, PickupType, PlainDate, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import { Pdok } from "@kliko/pdok"
import * as Arr from "effect/Array"
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import type * as Cookies from "effect/http/Cookies"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Random from "effect/Random"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import { Circulus, Registry, toCollector } from "../src/index.ts"

const http = FetchHttpClient.layer
const sdk = Circulus.layer.pipe(Layer.provide(http))

const stack = Calendar.layer(Effect.map(Effect.service(Circulus), (api) => Arr.of(toCollector(Registry.registry, api)))).pipe(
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

type Outcome =
  | "nextYear" // resolved at Circulus; container pickups after January next year
  | "thisYearOnly" // resolved at Circulus; pickups, but none next calendar year
  | "noSchedule" // resolved at Circulus; no container pickups (shared containers)
  | "elsewhere" // resolved at another collector
  | "missedPlain" // not found, no letter or addition
  | "missedSuffix" // not found, with a letter or addition (Circulus often holds the bare number)
  | `failed:${string}`
  | `flaky:${string}`

/** The containers: only these prove a household calendar. */
const CONTAINERS: ReadonlyArray<string> = ["GREY", "GREEN", "PAPER", "PACKAGES"]

/** Streams no rule maps, seen and accepted as "check with Circulus" (see VERIFICATION.md). */
const KNOWN_UNMAPPED: ReadonlyArray<string> = ["BEST-tas op afroep", "GFT op maat", "Restafval op maat"]

/** Circulus's name in the export for each type Kliko shows; an unmapped type is shown under that name already. */
const EXPORT_NAME: Readonly<Record<string, string>> = {
  GREY: "Restafval",
  GREEN: "GFT",
  PAPER: "Papier & karton",
  PACKAGES: "PMD",
  TREE: "Kerstboom"
}

const HOST = "https://mijn.circulus.nl"

/**
 * The oracle: `name|day` for every event in Circulus's calendar export for the
 * address, between two dates. Its own session, its own reading of the unit list,
 * nothing of the SDK's. Fails on anything it does not understand.
 */
const exportedDays = (id: string, from: string, to: string) =>
  Effect.gen(function*() {
    const [postCode = "", houseNumber = "", suffix = ""] = id.split(":")
    const jar = yield* Ref.make<ReadonlyArray<Cookies.Cookie>>([])
    const client = (yield* HttpClient.HttpClient).pipe(
      HttpClient.withCookiesRef(jar),
      HttpClient.transformResponse(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }))
    )
    const registered = yield* HttpClientRequest.post(`${HOST}/register/zipcode.json`).pipe(
      HttpClientRequest.bodyJson({ zipCode: postCode, number: houseNumber }),
      Effect.flatMap(client.execute),
      Effect.flatMap((r) => r.json)
    )
    const units = Schema.decodeUnknownOption(
      Schema.Struct({ customData: Schema.Struct({ addresses: Schema.Array(Schema.Struct({ address: Schema.String, authenticationUrl: Schema.String })) }) })
    )(registered)
    if (Option.isSome(units)) {
      const mine = Arr.filter(units.value.customData.addresses, (u) => {
        const [before = "", after = ""] = u.address.split(",")
        const tokens = before.trim().split(/\s+/)
        // The first such token after the street: an addition can repeat the number ("Teststraat 12 A 12").
        const at = tokens.indexOf(houseNumber, 1)
        return after.replace(/\s/g, "").toUpperCase().startsWith(postCode) && at > 0 &&
          tokens.slice(at + 1).join("").toUpperCase() === suffix
      })
      // On failure, how many matched and the labels' shapes (letters a, digits 9): never a label.
      const shape = (label: string) => label.replace(/[A-Za-z\u00C0-\u00FF]+/g, "a").replace(/[0-9]+/g, "9")
      assert.strictEqual(
        mine.length,
        1,
        `the oracle finds the unit once (${mine.length} of ${units.value.customData.addresses.length}: ${
          Arr.dedupe(Arr.map(units.value.customData.addresses, (u) => shape(u.address))).slice(0, 4).join(" / ")
        })`
      )
      yield* client.get(`${HOST}${mine[0]?.authenticationUrl ?? ""}`)
    }
    const years = Arr.range(Number(from.slice(0, 4)), Number(to.slice(0, 4)))
    const files = yield* Effect.forEach(years, (year) =>
      client.get(`${HOST}/afvalkalender.ics`, { urlParams: { year: String(year) } }).pipe(
        Effect.flatMap((r) => {
          assert.strictEqual(r.status, 200, "the export answers")
          assert.match(r.headers["content-type"] ?? "", /^text\/calendar/, "the export is a calendar")
          return r.text
        })
      ))
    const events = Arr.flatMap(files, (file) => {
      const lines = file.replace(/\r?\n[ \t]/g, "").split(/\r?\n/)
      assert.isFalse(Arr.some(lines, (l) => /^(RRULE|EXDATE|RDATE)[:;]/.test(l)), "the export lists every day")
      return Arr.map(file.replace(/\r?\n[ \t]/g, "").split("BEGIN:VEVENT").slice(1), (event) => {
        const day = /\nDTSTART;VALUE=DATE:(\d{4})(\d{2})(\d{2})\r?\n/.exec(event)
        const summary = /\nSUMMARY:(.*) wordt opgehaald\r?\n/.exec(event)
        assert.isNotNull(day, "every event is a whole day")
        assert.isNotNull(summary, "every event says what is collected")
        return `${(summary?.[1] ?? "").replace(/\\,/g, ",")}|${day?.[1]}-${day?.[2]}-${day?.[3]}`
      })
    })
    return Arr.dedupe(Arr.sort(Arr.filter(events, (e) => (e.split("|")[1] ?? "") >= from && (e.split("|")[1] ?? "") <= to), Order.String))
  })

const classify = (sampled: Sampled, seen: Array<string>, fidelity: Array<string>, unmatched: Array<string>, api: Circulus["Service"]) =>
  Effect.gen(function*() {
    const calendar = yield* Calendar.Calendar
    const today = yield* PlainDate.today()
    const at = yield* calendar.resolve(sampled.input)
    if (at.collector.id !== "circulus") return "elsewhere" satisfies Outcome
    // Past the turn of next year, where Circulus's JSON lists days its files don't hold yet.
    const to = PlainDate.addDays(today, 400)
    const pickups = yield* calendar.pickups(at, { from: today, to })
    const shown = Arr.dedupe(Arr.sort(
      Arr.map(pickups, (p) => `${EXPORT_NAME[PickupType.key(p.type)] ?? PickupType.key(p.type)}|${p.date}`),
      Order.String
    ))
    const exported = yield* exportedDays(at.address.id, today, to)
    fidelity.push(CoreTesting.compareDays(exported, shown))
    // Names only, never days: which export names Kliko showed under another name, and which it invented.
    const names = (pairs: ReadonlyArray<string>) => Arr.dedupe(Arr.map(pairs, (p) => p.split("|")[0] ?? ""))
    unmatched.push(
      ...Arr.map(Arr.difference(names(exported), names(shown)), (n) => `export:${n}`),
      ...Arr.map(Arr.difference(names(shown), names(exported)), (n) => `kliko:${n}`),
      // A day that differs, as its name and year only.
      ...Arr.map(Arr.difference(shown, exported), (p) => `extra:${p.slice(0, p.indexOf("|") + 5)}`),
      ...Arr.map(Arr.difference(exported, shown), (p) => `missing:${p.slice(0, p.indexOf("|") + 5)}`)
    )
    seen.push(...Arr.map(Arr.filter(pickups, (p) => PickupType.PickupType.guards.Unknown(p.type)), (p) => PickupType.key(p.type)))
    const containers = Arr.filter(pickups, (p) => Arr.contains(CONTAINERS, PickupType.key(p.type)))
    if (containers.length === 0) return "noSchedule" satisfies Outcome
    const year = Number(today.slice(0, 4))
    const reach = today.slice(5) >= "12-01" ? `${year + 1}-01-31` : PlainDate.addDays(today, 14)
    return (Arr.some(containers, (p) => p.date > reach) ? "nextYear" : "thisYearOnly") satisfies Outcome
  }).pipe(
    Effect.catch((error): Effect.Effect<Outcome> => {
      if (error._tag === "CollectorUnavailable") {
        // The SDK's own wording of where the answer broke: fixed text, never response content.
        return Effect.flatMap(Effect.orDie(Address.toQuery(sampled.input)), api.findAddresses).pipe(
          Effect.map(() => `failed:${error.detail}`),
          Effect.catch((e) => Effect.succeed(`failed:${error.detail} (${"issue" in e ? e.issue : e._tag})`)),
          Effect.map((o): Outcome => `failed:${o.slice("failed:".length)}`)
        )
      }
      const missed: Outcome = sampled.hasSuffix ? "missedSuffix" : "missedPlain"
      return Effect.succeed<Outcome>(error._tag === "AddressNotFound" || error._tag === "AmbiguousAddress" ? missed : `failed:${error._tag}`)
    }),
    // An assertion in the oracle is a defect: counted by its own message, never the address.
    Effect.catchDefect((defect): Effect.Effect<Outcome> =>
      Effect.succeed<Outcome>(`failed:oracle ${defect instanceof Error ? defect.message.split(": expected")[0] ?? "" : "defect"}`))
  )

const count = (outcomes: ReadonlyArray<Outcome>, outcome: Outcome) => Arr.filter(outcomes, (o) => o === outcome).length

const sample = (code: string, samples: number) =>
  Effect.gen(function*() {
    const seen: Array<string> = []
    const fidelity: Array<string> = []
    const unmatched: Array<string> = []
    const api = yield* Circulus
    const sampled = yield* Effect.forEach(Arr.makeBy(samples, () => code), (c) =>
      randomAddress(c).pipe(Effect.orElseSucceed(() => Option.none<Sampled>())))
    const outcomes = yield* Effect.forEach(Arr.getSomes(sampled), (s) => CoreTesting.retryFailedOnce(classify(s, seen, fidelity, unmatched, api)), { concurrency: 2 })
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
      unmatchedNames: Arr.dedupe(unmatched),
      sameDaysAsPublished: Arr.filter(fidelity, (f) => f === "same").length,
      differentDays: Arr.filter(fidelity, (f) => f !== "same")
    }
  })

const samplesWanted = Config.Int("KLIKO_LIVE_SAMPLES").pipe(Config.withDefault(4))

const report = (line: Record<string, unknown>) => {
  const file = process.env["KLIKO_LIVE_REPORT"]
  if (file !== undefined) appendFileSync(file, `${JSON.stringify({ entry: "circulus", ...line })}\n`)
}

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: every served municipality", () => {
  it.live.each(Registry.registry.served)("Circulus: $municipality.name", ({ municipality }) =>
    Effect.gen(function*() {
      const tally = yield* sample(municipality.code, yield* samplesWanted)
      report({ code: municipality.code, ...tally })
      assert.deepStrictEqual(tally.failed, [], "no lookup failed")
      assert.deepStrictEqual(tally.differentDays, [], "Kliko shows exactly the days, under the names, Circulus exports")
      assert.strictEqual(tally.elsewhere, 0, "no address resolves at another collector")
      assert.isAbove(tally.nextYear, 0, "random addresses here resolve with next year's pickups")
      assert.strictEqual(tally.thisYearOnly, 0, "no address has pickups this year but none next year")
      assert.deepStrictEqual(Arr.difference(tally.unknownPairs, KNOWN_UNMAPPED), [], "every stream Circulus lists is mapped or known")
    }).pipe(Effect.provide(stack)), 300_000)
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: Circulus's own answers", () => {
  const collector = Effect.map(Effect.service(Circulus), (api) => toCollector(Registry.registry, api))

  it.live("an unknown address is AddressNotFound", () =>
    Effect.gen(function*() {
      // 0000ZZ cannot exist: Dutch postcodes start at 1000.
      const query = yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" }))
      const error = yield* Effect.flip((yield* collector).findAddresses(query))
      assert.strictEqual(error._tag, "AddressNotFound")
    }).pipe(Effect.provide(sdk)), 30_000)

  it.live("a unit that does not exist is not confirmed", () =>
    Effect.gen(function*() {
      const sampled = yield* randomAddress("0200").pipe(Effect.flatMap(Effect.fromOption), Effect.retry({ times: 3 })) // Apeldoorn
      // No real address has the addition ZZ9: Circulus must not answer for it.
      const query = yield* Effect.orDie(
        Address.toQuery({ postCode: sampled.input.postCode, houseNumber: sampled.input.houseNumber, addition: "ZZ9" })
      )
      const outcome = yield* (yield* collector).findAddresses(query).pipe(
        Effect.map(() => "found"),
        Effect.catch((e) => Effect.succeed(e._tag))
      )
      assert.strictEqual(outcome, "AddressNotFound")
    }).pipe(Effect.provide(Layer.merge(sdk, http))), 30_000)
})
