/**
 * Contract test against the real API: the proof behind the registry, the
 * canary for upstream drift, and the reminder for municipalities moving to
 * ROVA. Skipped unless `KLIKO_LIVE=1`.
 *
 * For every served municipality it picks random addresses from PDOK at run
 * time and asks the full stack (PDOK locator, the ROVA collector) about them.
 * Addresses are never written down or logged: only counts are, and ROVA's own
 * names for streams no rule covers.
 *
 * A municipality ROVA takes over on a known date (`Registry.starts`) is
 * sampled like any other, its days compared from the first day on. From the
 * day after that day its line reports "switched" and does not fail: the entry
 * stays, so days before the switch remain gaps, never "no pickups".
 *
 * An upcoming municipality (`Registry.upcoming`) is skipped until its date.
 * From then on it is sampled at ROVA and the test fails with "due", counts
 * attached, until it is verified and moved to `served`. One without ROVA's
 * number (Arnhem) fails with "due" as soon as ROVA lists it, so it can be
 * proven and given a `starts` entry before its date.
 *
 *   KLIKO_LIVE=1 bun run test
 *   KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=8 bun run test           # more addresses per municipality
 *   KLIKO_LIVE=1 KLIKO_LIVE_REPORT=/tmp/rova.jsonl ...        # counts per municipality, one JSON line each
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Calendar, PlainDate, ResponseCache } from "@kliko/core"
import { Pdok } from "@kliko/pdok"
import { LiveSample, PublicationWatch } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { Registry, Rova, RovaConfig, toCollector } from "../src/index.ts"
import { gripShape, KNOWN_UNMAPPED, ownAnswer, sample, type Tally, watched } from "./liveClassify.ts"
import * as Limits from "./liveLimits.ts"
import * as Reminders from "./reminders.ts"
import * as Withdrawn from "./withdrawn.ts"
import { WITHDRAWN } from "./withdrawn.ts"

const http = FetchHttpClient.layer
const sdk = Rova.layer.pipe(Layer.provide(http))

/** The full stack over one registry: PDOK routes, ROVA answers. */
const stackFor = (registry: Registry.Registry) =>
  Calendar.layer(Effect.map(Effect.service(Rova), (api) => Arr.of(toCollector(registry, api)))).pipe(
    Layer.provide(ResponseCache.layerNone),
    Layer.provide(Pdok.layer().pipe(Layer.provide(http))),
    Layer.provideMerge(sdk),
    Layer.provideMerge(http)
  )
const stack = stackFor(Registry.registry)

const RawMunicipality = Schema.Struct({ id: Schema.Int, name: Schema.String })

/** Letters only, lower case: ROVA writes "Oost-Gelre" where the CBS writes "Oost Gelre". */
const nameKey = (name: string) => name.toLowerCase().replace(/[^a-z]/g, "")

/** The municipalities ROVA's own API lists (`/api/municipalities`), as name keys, within 30 seconds. */
const listedAtRova = Effect.gen(function*() {
  const client = (yield* HttpClient.HttpClient).pipe(
    HttpClient.mapRequest(HttpClientRequest.setHeader("Accept", "application/json"))
  )
  const response = yield* client.get("https://www.rova.nl/api/municipalities")
  const listed = yield* HttpClientResponse.schemaBodyJson(Schema.Array(RawMunicipality))(response)
  return Arr.map(listed, (m) => nameKey(m.name))
}).pipe(Effect.timeout("30 seconds"))

/** `KLIKO_LIVE_SAMPLES` addresses per municipality (6 nightly, 30 or more to admit): read here too, for the tests' timeouts. */
const SAMPLES = Number(process.env["KLIKO_LIVE_SAMPLES"] ?? "4")

/** A first sample under its own limit, growing with the sample; cut off, it writes the homes judged so far, marked incomplete, and fails. */
const firstSample = (code: string, line: Record<string, unknown>) =>
  Effect.gen(function*() {
    const samples = yield* LiveSample.samplesWanted
    return yield* LiveSample.firstSample(
      samples,
      Limits.firstLimit(samples),
      (progress: (sofar: Tally) => void) => sample(code, samples, progress),
      (stopped) => report({ ...line, ...stopped })
    )
  })

/** Counts only: one JSON line per municipality, for VERIFICATION.md and the nightly summary. */
const report = (line: Record<string, unknown>) =>
  LiveSample.report({ entry: "rova", ...line })

describe("gripShape", () => {
  it("names each GRIP answer in fixed words, without digits", () => {
    const json = "application/json"
    const some = Option.some
    const none = Option.none()
    const cases = [
      gripShape(204, "", none, 200),
      gripShape(500, json, some({ code: "ADDRESS_INVALID" }), 200),
      gripShape(500, json, some({ code: "ADDRESS_INVALID" }), 404),
      gripShape(500, json, some({ code: "OTHER" }), 200),
      gripShape(502, "text/html", none, 200),
      gripShape(403, "text/html", none, 200),
      gripShape(301, "text/html", none, 200),
      gripShape(202, json, some({}), 200),
      gripShape(200, "text/html", none, 200),
      gripShape(200, json, none, 200),
      gripShape(200, json, some({ nextDate: { date: "2027-01-09" }, fullSchedule: ["2027-01-09"] }), 200),
      gripShape(200, json, some({ nextDate: null, fullSchedule: ["09-01-2027"] }), 200),
      gripShape(200, json, some({ nextDate: "soon" }), 200)
    ]
    assert.deepStrictEqual(cases, [
      "no content",
      "address invalid, yet the address endpoint knows it",
      "address invalid, nor does the address endpoint know it",
      "a server error with JSON",
      "a server error",
      "a client error",
      "a redirect",
      "another success with JSON",
      "not JSON",
      "JSON that does not parse",
      "readable now",
      "readable raw, not by the SDK",
      "another shape"
    ])
    assert.isFalse(cases.some((c) => /\d/.test(c)))
  })
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: every served municipality", () => {
  it.live.each(Registry.registry.served)("ROVA: $municipality.name", ({ municipality }) =>
    Effect.gen(function*() {
      const tally = yield* firstSample(municipality.code, { code: municipality.code })
      report({ code: municipality.code, ...tally })
      assert.deepStrictEqual(tally.failed, [], "no lookup failed")
      assert.deepStrictEqual(tally.differentDays, [], "Kliko shows exactly the days ROVA publishes")
      assert.strictEqual(tally.elsewhere, 0, "no address resolves at another collector")
      assert.isAbove(tally.nextYear, 0, "random addresses here resolve with next year's pickups")
      assert.strictEqual(tally.thisYearOnly, 0, "no address has pickups this year but none next year")
      // An unmapped stream counts as a bin to put out: a new one (say, the GRIP-wagen under a new
      // name) must be looked at, not passed quietly. ROVA's names only; never an address.
      assert.deepStrictEqual(Arr.difference(tally.unknownPairs, KNOWN_UNMAPPED), [], "every stream ROVA lists is mapped or known")
    }).pipe(Effect.provide(stack)), Limits.testTimeout(SAMPLES))
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: dated starts", () => {
  it.live("dated starts: listed, and kept once the first day has passed", () =>
    Effect.gen(function*() {
      const today = yield* PlainDate.today()
      // One line per start: "not yet" until its first day, then "switched", never due. The entry stays, so a past
      // day before it stays a gap (`Testing.startsPassed`).
      for (const start of Registry.registry.starts) {
        const line = { watch: `ROVA starts in ${start.municipality.name} on ${start.firstDay}`, code: start.municipality.code }
        if (Reminders.startPassed(start.firstDay, today)) PublicationWatch.switched(line)
        else PublicationWatch.remind({ ...line, due: false })
      }
    }).pipe(Effect.provide(stack)), 30_000)
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: municipalities moving to ROVA, due once their date passes", () => {
  it.live.each(Registry.registry.upcoming)("$municipality.name, from $from", (upcoming) =>
    Effect.gen(function*() {
      const today = yield* PlainDate.today()
      // A reminder in the summary: due once its date has passed, or (without ROVA's number yet) once ROVA lists it.
      const remind = (listedNow: boolean) =>
        PublicationWatch.remind({
          watch: `${upcoming.municipality.name} moves to ROVA on ${upcoming.from}`,
          code: upcoming.municipality.code,
          due: Reminders.moveDue(upcoming.from, today, listedNow)
        })
      if (upcoming.rovaId !== undefined) remind(false)
      if (upcoming.rovaId === undefined) {
        const listed = yield* listedAtRova
        // The list must be ROVA's own: every municipality it serves is on it, so an absence means something.
        const missing = Arr.filter(Registry.registry.served, (s) => !Arr.contains(listed, nameKey(s.municipality.name)))
        assert.deepStrictEqual(Arr.map(missing, (s) => s.municipality.name), [], "ROVA lists every municipality it serves")
        remind(Arr.contains(listed, nameKey(upcoming.municipality.name)))
        // ROVA lists a municipality once it has its addresses: from then it can be proven before its date.
        assert.notInclude(
          listed,
          nameKey(upcoming.municipality.name),
          `due: ROVA now lists ${upcoming.municipality.name}. Add its number (rovaId), sample it at 30, and once proven ` +
            `serve it with a starts entry from ${upcoming.from} (no previous when a collector in Kliko hands it over)`
        )
      }
      if (today < upcoming.from) return // not due yet: nothing to do
      assert.isDefined(upcoming.rovaId, `due since ${upcoming.from}: look up ROVA's number for it in /api/municipalities`)
      const candidate: Registry.Registry = {
        ...Registry.registry,
        served: [{ rovaId: upcoming.rovaId ?? 0, municipality: upcoming.municipality }],
        starts: [{ municipality: upcoming.municipality, firstDay: upcoming.from }]
      }
      const line = { code: upcoming.municipality.code, due: upcoming.from }
      const tally = yield* firstSample(upcoming.municipality.code, line).pipe(Effect.provide(stackFor(candidate)))
      report({ ...line, ...tally })
      // Always fails once due: the reminder to verify it and move it to `served`
      // (see .github/live-check.md), taking it off its old collector in the same change.
      assert.fail(
        `due since ${upcoming.from}: ${tally.nextYear} of ${tally.tried} sampled homes have ROVA pickups next year. ` +
          "Verify with more samples, then move it to served."
      )
    }).pipe(Effect.provide(http)), Limits.testTimeout(SAMPLES))
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: excluded municipalities", () => {
  it.live.each(Registry.registry.excluded)("$municipality.name never reaches ROVA", ({ municipality }) =>
    Effect.gen(function*() {
      const collector = toCollector(Registry.registry, yield* Rova)
      const outcomes = yield* Effect.forEach(Arr.makeBy(4, () => municipality.code), (code) =>
        LiveSample.someAddress({ code }).pipe(
          Effect.flatMap((s) => Effect.orDie(Address.toQuery(s.input))),
          // Through the host's latch, reduced to a tag first: a surprise success would otherwise print the address.
          Effect.flatMap((query) => ownAnswer(collector.findAddresses(query))),
          // PDOK refusing a draw (403, 429) fails the test: never counted as a neighbour's answer.
          Effect.catchIf((error) => !LiveSample.isRefused(error), (error) => Effect.succeed(String(error._tag)))
        ))
      assert.notInclude(outcomes, "found")
    }).pipe(Effect.provide(Layer.merge(sdk, http))), 60_000)
})

/**
 * The withdrawn watch's plan, also its test's time limit (`PublicationWatch.testTimeout`). Its probe asks the SDK
 * (one `Upstream.send` at ROVA's request timeout, retries included) and, on ROVA's 500, asks again raw, one
 * attempt at the same timeout.
 */
const WITHDRAWN_WATCH: PublicationWatch.Plan = {
  homes: 4,
  probeTimeout: Duration.sum(PublicationWatch.sendBound(RovaConfig.DEFAULT_REQUEST_TIMEOUT), RovaConfig.DEFAULT_REQUEST_TIMEOUT)
}

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: left out until ROVA answers again", () => {
  it.live.each(WITHDRAWN)("$municipality.name: due once ROVA answers its addresses again", (withdrawn) =>
    Effect.gen(function*() {
      const candidate: Registry.Registry = {
        ...Registry.registry,
        served: [withdrawn],
        excluded: Arr.filter(Registry.registry.excluded, (x) => x.municipality.code !== withdrawn.municipality.code),
        starts: [],
        upcoming: []
      }
      const collector = toCollector(candidate, yield* Rova)
      const client = (yield* HttpClient.HttpClient).pipe(HttpClient.followRedirects(0))
      // ROVA's refusal and an outage's 500 share the SDK's tag: ask again, raw, and judge the body (never logged).
      const refusedRaw = (input: LiveSample.Sampled["input"]) =>
        client.get("https://www.rova.nl/api/address", {
          urlParams: { postalCode: input.postCode, housenumber: String(input.houseNumber), addition: `${input.houseLetter}${input.addition}`.toUpperCase() },
          headers: { Accept: "application/json" }
        }).pipe(
          Effect.flatMap((response) =>
            response.json.pipe(Effect.map((body) => Withdrawn.isRefusal(response.status, body)), Effect.orElseSucceed(() => false))),
          Effect.timeout(RovaConfig.DEFAULT_REQUEST_TIMEOUT)
        )
      const counts = yield* PublicationWatch.probe({
        ...WITHDRAWN_WATCH,
        area: { code: withdrawn.municipality.code },
        // Through the host's latch (`watched`): nothing asked once the host has stopped, and its refusal counts there.
        probe: (home) =>
          watched(Effect.orDie(Address.toQuery(home.input)).pipe(
            Effect.flatMap(collector.findAddresses),
            // Reduced to a word first: a success would otherwise print the address.
            Effect.map((): Withdrawn.Seen => "found"),
            Effect.catchTags({
              AddressNotFound: () => Effect.succeed<Withdrawn.Seen>("notFound"),
              CollectorUnavailable: (e) =>
                e.detail === Withdrawn.REFUSAL_DETAIL
                  ? Effect.flatMap(refusedRaw(home.input), (refused) =>
                    refused ? Effect.succeed<Withdrawn.Seen>("refused") : Effect.fail(new Withdrawn.NotRovaRefusal()))
                  : Effect.fail(e)
            }),
            Effect.map(Withdrawn.judge)
          ))
      })
      const verdict = PublicationWatch.verdict(counts)
      PublicationWatch.report({ watch: `${withdrawn.municipality.name} refused by ROVA`, code: withdrawn.municipality.code, counts, verdict })
      report({ code: withdrawn.municipality.code, watch: "withdrawn", tried: counts.asked, byTag: Withdrawn.byTag(counts) })
      assert.strictEqual(
        verdict,
        "notYet",
        PublicationWatch.message(
          verdict,
          counts,
          `ROVA answers ${counts.published} of ${counts.asked} sampled ${withdrawn.municipality.name} homes again. ` +
            "Verify at 30 samples, then move it back to served (see .github/live-check.md)"
        )
      )
    }).pipe(Effect.provide(Layer.merge(sdk, http))), PublicationWatch.testTimeout(WITHDRAWN_WATCH))
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: ROVA's own answers", () => {
  const collector = Effect.map(Effect.service(Rova), (api) => toCollector(Registry.registry, api))

  it.live("an unknown address is AddressNotFound", () =>
    Effect.gen(function*() {
      // 0000ZZ cannot exist: Dutch postcodes start at 1000.
      const query = yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" }))
      // Through the host's latch (`ownAnswer`): stopped, unasked, once the host has stopped.
      assert.strictEqual(yield* ownAnswer((yield* collector).findAddresses(query)), "AddressNotFound")
    }).pipe(Effect.provide(sdk)), 30_000)

  it.live("a unit that does not exist is not confirmed", () =>
    Effect.gen(function*() {
      const sampled = yield* LiveSample.someAddress({ code: "0193" }) // Zwolle
      // No real address has the addition ZZ9: ROVA must not answer for it.
      const query = yield* Effect.orDie(
        Address.toQuery({ postCode: sampled.input.postCode, houseNumber: sampled.input.houseNumber, addition: "ZZ9" })
      )
      assert.strictEqual(yield* ownAnswer((yield* collector).findAddresses(query)), "AddressNotFound")
    }).pipe(Effect.provide(Layer.merge(sdk, http))), 30_000)
})
