/**
 * The Amsterdam live test's stop, offline: one host, api.data.amsterdam.nl, for the SDK, the oracle and the raw
 * requests, the homes asked two at a time. Two ways to stop. The host's latch (`LiveRefusal`): its first 403 or 429
 * or three homes in a row it could not be reached for. And the key: the SDK reads every 401 or 403 (and Amsterdam's
 * "invalid API key") as a refused or missing key, without a status, so after the first such answer nothing more is
 * asked and the nightly summary files every home with the key ("API key"), never as a block. Once stopped, a sample
 * draws and asks nothing. Runs the live test's own `sample`, the real SDK and Calendar over an in-memory Amsterdam
 * (its `Testing.respond`) and PDOK; "now" from TestClock. The live test's default stop has a case of its own, the
 * only one that uses it. Only 0000ZZ, Teststraat, Testdorp.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Calendar, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import { LiveRefusal, LiveSample } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientError from "effect/http/HttpClientError"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import { TestClock } from "effect/testing"
import { readFileSync } from "node:fs"
import { classOfKind, failureKind } from "../../../scripts/live-signals.ts"
import { Amsterdam, Registry, Testing, toCollector } from "../src/index.ts"
import { HostStopped, hostStop, KEY_STOPPED, makeStop, makeTableSample, ownAnswer, sample, type Stratum, watched } from "./liveClassify.ts"

// The shared sampler's draws: a fixed seed, so no test prints a random one.
process.env["KLIKO_LIVE_SEED"] ??= "1"

const NAME = "Amsterdam at api.data.amsterdam.nl"
const amsterdam = Registry.registry.served.find((s) => s.code === "0363")!

/**
 * How the host answers: normally; 401, 403 or Amsterdam's 400 "invalid API key" to everything (the key); 429 to
 * everything; no connection; or only the raw requests (no SDK user agent: the oracle) refused or hanging.
 */
type Mode = "up" | "key401" | "key403" | "key400" | "throttles" | "down" | "oracleRefuses" | "oracleHangs"

const json = (request: Parameters<Parameters<typeof HttpClient.make>[0]>[0], status: number, body: unknown) =>
  HttpClientResponse.fromWeb(request, new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }))

/** The table's page with every row's four-weekly note blank (`null`), as Amsterdam lists most rows. */
const withoutNotes = (body: unknown): unknown => {
  const page = body as { _embedded?: { afvalwijzer?: ReadonlyArray<Record<string, unknown>> } }
  const rows = page._embedded?.afvalwijzer
  return rows === undefined ? body : { ...page, _embedded: { afvalwijzer: rows.map((row) => ({ afvalwijzerAfvalkalenderOpmerking: null, ...row })) } }
}

/** PDOK holding four addresses, every row 0000ZZ `house` (1: a home with bins; 9: one Amsterdam does not list). */
const at = (mode: Mode, house = 1) => {
  const state = { mode, house, asked: 0, pdok: 0 }
  const http = HttpClient.make((request, url) => {
    if (url.hostname.endsWith("pdok.nl")) {
      state.pdok += 1
      const docs = url.searchParams.get("rows") === "0" ? [] : [{ postcode: "0000ZZ", huisnummer: state.house }]
      return Effect.succeed(json(request, 200, { response: { numFound: 4, start: Number(url.searchParams.get("start")), docs } }))
    }
    state.asked += 1
    const oracle = !(request.headers["user-agent"] ?? "").startsWith("kliko-amsterdam")
    const m = state.mode
    if (m === "key401") return Effect.succeed(json(request, 401, { detail: "Unauthorized" }))
    if (m === "key403" || (m === "oracleRefuses" && oracle)) return Effect.succeed(json(request, 403, { detail: "Forbidden" }))
    if (m === "key400") return Effect.succeed(json(request, 400, { message: "invalid API key" }))
    if (m === "throttles") return Effect.succeed(json(request, 429, { detail: "Slow down" }))
    if (m === "oracleHangs" && oracle) return Effect.never
    if (m === "down") return Effect.fail(new HttpClientError.HttpClientError({ reason: new HttpClientError.TransportError({ request, description: "refused" }) }))
    // The SDK's fake rows lack the note the live oracle also reads (`afvalwijzerAfvalkalenderOpmerking`): none here.
    return Effect.flatMap(Testing.respond(Testing.defaultTable)(request, url), (response) =>
      Effect.map(response.json, (body) => json(request, response.status, withoutNotes(body))))
  })
  return { state, http }
}

/** The SDK, with a (dummy) key or none: Amsterdam's words differ, "API key refused" or "API key required". */
const sdkLayer = (http: HttpClient.HttpClient, keyed = true) =>
  Amsterdam.layerWith(keyed ? { apiKey: Option.some(Redacted.make("dummy")) } : {}).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, http)))

const layer = (http: HttpClient.HttpClient, keyed = true) =>
  Calendar.layer(Effect.map(Effect.service(Amsterdam), (api) => Arr.of(toCollector(Registry.registry, api)))).pipe(
    Layer.provide(ResponseCache.layerNone),
    Layer.provide(CoreTesting.layerLocator({ "0000ZZ": [amsterdam] })),
    Layer.provideMerge(sdkLayer(http, keyed)),
    Layer.merge(Layer.succeed(HttpClient.HttpClient, http))
  )

const anyAddress: Stratum = { name: "Amsterdam, any address", sample: (n) => LiveSample.randomAddresses({ code: "0363", filter: "*:*" }, n), weight: 1 }

/** `homes` homes sampled in Amsterdam, run to the end on TestClock, through `stop` (the live test's own when absent). */
const sampled = (homes: number, http: HttpClient.HttpClient, stop?: ReturnType<typeof makeStop>, keyed = true) =>
  Effect.gen(function*() {
    const fiber = yield* Effect.forkChild(sample(anyAddress, homes, stop).pipe(Effect.provide(layer(http, keyed))))
    for (const _ of Arr.range(1, 160)) yield* TestClock.adjust("30 seconds")
    return yield* Fiber.join(fiber)
  })

const setUp = Effect.gen(function*() {
  yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-20T11:00:00Z")))
  yield* LiveSample.resetRefusal
})

const fresh = () => makeStop(NAME)
const isNetwork = (f: string) => /^failed:network: /.test(f)
/** How the nightly summary files an outcome (`scripts/live-signals.ts`). */
const filed = (outcome: string) => [failureKind(outcome), classOfKind(failureKind(outcome))]

describe("Amsterdam's live test stops its one host, and after a refused key", () => {
  it.effect("the live test's own stop: a 429 stops the host, and a later sample asks nothing", () =>
    Effect.gen(function*() {
      yield* setUp
      const { state, http } = at("throttles")
      const first = yield* sampled(4, http)
      assert.match(first.failed[0] ?? "", /^failed:rateLimited: .*HTTP 429\b/)
      const asked = state.asked
      assert.isAtMost(asked, 2 * 4, "at most the two homes under way asked, each tried four times by the SDK")
      const later = yield* sampled(30, http)
      assert.deepStrictEqual([later.tried, later.failed], [30, Arr.makeBy(30, () => LiveRefusal.stoppedAfter(NAME, 429))])
      assert.strictEqual(state.asked, asked)
      assert.isTrue(hostStop.halted())
    }))

  it.effect.each([
    ["key403", true, "API key refused"],
    ["key401", true, "API key refused"],
    ["key400", true, "API key refused"],
    ["key403", false, "API key required"],
    ["key401", false, "API key required"]
  ] as const)("Amsterdam's %s (key configured: %s) stops every later home, all filed with the key, never as a block", ([mode, keyed, words]) =>
    Effect.gen(function*() {
      yield* setUp
      const { state, http } = at(mode)
      const stop = fresh()
      const homes = yield* sampled(4, http, stop, keyed)
      assert.strictEqual(homes.failed.length, 4)
      const own = Arr.filter(homes.failed, (f) => f !== KEY_STOPPED)
      assert.isTrue(own.length >= 1 && own.length <= 2, homes.failed.join("; "))
      assert.isTrue(Arr.every(own, (f) => f.startsWith("failed:refused: ") && f.endsWith(words)), own.join("; "))
      assert.deepStrictEqual(homes.failed.slice(own.length), Arr.makeBy(4 - own.length, () => KEY_STOPPED))
      // The SDK never asks a refused key again; the live test asks it once per home under way.
      assert.strictEqual(state.asked, own.length)
      assert.isTrue(stop.keyRefused())
      assert.isFalse(stop.latch.halted(), "not the host's latch: no 403 of the host's own")
      // Every home, asked or not, filed with the key ("API key": renew it), never under [refused].
      for (const outcome of homes.failed) assert.deepStrictEqual(filed(outcome), ["API key", "look at it"], outcome)
      const before = { asked: state.asked, pdok: state.pdok }
      const later = yield* sampled(6, http, stop, keyed)
      assert.deepStrictEqual(later.failed, Arr.makeBy(6, () => KEY_STOPPED))
      assert.deepStrictEqual({ asked: state.asked, pdok: state.pdok }, before, "nothing drawn, nothing asked")
    }))

  it.effect("a host that throttles (429) is stopped at its first lookup; homes under way fail, no more is asked", () =>
    Effect.gen(function*() {
      yield* setUp
      const { state, http } = at("throttles")
      const homes = yield* sampled(4, http, fresh())
      const own = Arr.filter(homes.failed, (f) => LiveRefusal.isRefusal(f) && !f.includes("stopped"))
      assert.isTrue(own.length >= 1 && own.length <= 2, homes.failed.join("; "))
      assert.deepStrictEqual(homes.failed.slice(own.length), Arr.makeBy(4 - own.length, () => LiveRefusal.stoppedAfter(NAME, 429)))
      // The SDK tries a 429 again within the one lookup itself, three times (`Retry.ts`).
      assert.strictEqual(state.asked, own.length * 4)
      for (const outcome of homes.failed) assert.strictEqual(filed(outcome)[1], "refused", outcome)
    }))

  it.effect("three homes in a row unreachable stop the host; a later sample draws and asks nothing", () =>
    Effect.gen(function*() {
      yield* setUp
      const { state, http } = at("down")
      const stop = fresh()
      yield* sampled(2, http, stop)
      assert.isFalse(stop.halted(), "two in a row")
      const next = yield* sampled(4, http, stop)
      const own = Arr.filter(next.failed, isNetwork).length
      assert.isTrue(own >= 1 && own <= 2, next.failed.join("; "))
      assert.deepStrictEqual(next.failed.slice(own), Arr.makeBy(4 - own, () => LiveRefusal.unreachableAfter(NAME, "network")))
      const before = { asked: state.asked, pdok: state.pdok }
      const later = yield* sampled(6, http, stop)
      assert.deepStrictEqual(later.failed, Arr.makeBy(6, () => LiveRefusal.unreachableAfter(NAME, "network")))
      assert.deepStrictEqual({ asked: state.asked, pdok: state.pdok }, before)
    }))

  it.effect("an answer resets the count: a home Amsterdam does not list", () =>
    Effect.gen(function*() {
      yield* setUp
      const { state, http } = at("down")
      const stop = fresh()
      yield* sampled(1, http, stop)
      yield* sampled(1, http, stop)
      state.mode = "up"
      state.house = 9
      const unlisted = yield* sampled(1, http, stop)
      assert.deepStrictEqual([unlisted.notInTable, unlisted.failed], [1, []])
      state.mode = "down"
      yield* sampled(1, http, stop)
      yield* sampled(1, http, stop)
      assert.isFalse(stop.halted(), "two in a row after the unlisted home")
    }))

  it.effect("the oracle's own 403 stops the host, as a refusal the summary files under refused", () =>
    Effect.gen(function*() {
      yield* setUp
      const { http } = at("oracleRefuses")
      const homes = yield* sampled(3, http, fresh())
      assert.strictEqual(homes.failed[0], "failed:refused: oracle: HTTP 403")
      assert.deepStrictEqual(filed(homes.failed[0] ?? ""), ["refused HTTP 403", "refused"])
      assert.include(homes.failed, LiveRefusal.stoppedAfter(NAME, 403))
    }))

  it.effect("an oracle request that hangs times out, and three such homes stop the host", () =>
    Effect.gen(function*() {
      yield* setUp
      const { http } = at("oracleHangs")
      const stop = fresh()
      const homes = yield* sampled(5, http, stop)
      assert.isTrue(stop.halted())
      assert.isTrue(Arr.every(homes.failed, (f) => f === "failed:timeout: oracle: no answer within 30 seconds" || f === LiveRefusal.unreachableAfter(NAME, "timeout")), homes.failed.join("; "))
    }))

  it.effect("an own-answer lookup: AddressNotFound is an answer, a refused key stops the rest, and once stopped nothing is asked", () =>
    Effect.gen(function*() {
      yield* setUp
      const { state, http } = at("up")
      const stop = fresh()
      const lookup = () =>
        Effect.gen(function*() {
          const query = yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: "9" }))
          return yield* ownAnswer(toCollector(Registry.registry, yield* Amsterdam).findAddresses(query), stop)
        }).pipe(Effect.provide(sdkLayer(http)))
      assert.strictEqual(yield* lookup(), "AddressNotFound")
      state.mode = "key403"
      assert.match(yield* lookup(), /^failed:refused: .*API key refused$/)
      const before = state.asked
      assert.strictEqual(yield* lookup(), KEY_STOPPED)
      assert.strictEqual(state.asked, before)
    }))

  it.effect("a check outside the homes (`watched`): its 403 or 429 stops the host, and once stopped it asks nothing", () =>
    Effect.gen(function*() {
      yield* setUp
      const { state, http } = at("up")
      const stop = fresh()
      const check = watched(Effect.flatMap(HttpClient.filterStatusOk(http).get("https://api.data.amsterdam.nl/v1/afvalwijzer/afvalwijzer/"), (r) => r.json), stop)
      yield* check
      assert.isFalse(stop.halted())
      state.mode = "throttles"
      assert.strictEqual((yield* Effect.flip(check))._tag, "HttpClientError", "the check's own failure is unchanged")
      assert.isTrue(stop.latch.refused())
      const before = state.asked
      const stopped = yield* Effect.flip(check)
      assert.instanceOf(stopped, HostStopped)
      assert.strictEqual((stopped as HostStopped).outcome, LiveRefusal.stoppedAfter(NAME, 429))
      assert.strictEqual(state.asked, before, "nothing asked once stopped")
    }))

  it.effect("while the host answers, nothing changes: every home asked, none stopped", () =>
    Effect.gen(function*() {
      yield* setUp
      const { http } = at("up")
      const stop = fresh()
      const homes = yield* sampled(4, http, stop)
      assert.deepStrictEqual([homes.tried, homes.failed, homes.dated, homes.sameDaysAsRules], [4, [], 4, 4])
      assert.isFalse(stop.halted())
    }))
})

describe("the live test asks Amsterdam through the file's stop", () => {
  const live = readFileSync(new URL("./live.test.ts", import.meta.url), "utf8")
  const classify = readFileSync(new URL("./liveClassify.ts", import.meta.url), "utf8")
  it("samples through `sample`'s default stop, its own answers through `ownAnswer`, its other checks on the host through `watched`", () => {
    assert.include(live, "const tally = yield* sample(stratum, (yield* LiveSample.samplesWanted) * stratum.weight)")
    assert.strictEqual(live.split("yield* ownAnswer((yield* collector).findAddresses(query))").length - 1, 2)
    // The planned-runs watch's two requests and the weekly survey's pages; the GitHub check asks another host.
    assert.strictEqual(live.split("watched(").length - 1, 3)
    assert.include(live, "return watched(Effect.flatMap(\n          client.get(TABLE, {")
    assert.include(classify, "yield* Effect.forEach(sampled, (s) => stop.ask(classify(s, tally)), { concurrency: 2 })")
    assert.include(classify, "yield* LiveOutcome.oracle(Effect.flatMap(client.get(TABLE, { urlParams: params }), HttpClientResponse.schemaBodyJson(RawPage)))")
  })
})

describe("Amsterdam table draws", () => {
  const filter = { afvalwijzerAfvalkalenderFrequentie: "om de 4 weken" }
  const page = (totalElements?: number, afvalwijzer: unknown[] = []) => ({ page: { totalElements }, _embedded: { afvalwijzer } })

  const unusable = { postcode: null, huisnummer: null, huisletter: null, huisnummertoevoeging: null }
  for (const [reason, responses] of Object.entries({
    zeroMatches: [page(0)],
    missingCount: [page()],
    emptyPage: [page(1), page(1)],
    unusableRow: [page(1), page(1, [unusable])],
    decode: Array(3).fill({ detail: "private" }),
    httpClient: [400, 400, 400],
    httpServer: [500, 500, 500],
    http: [300, 300, 300],
    transport: ["down", "down", "down"]
  })) {
    it.effect(`counts only the final outcome of each draw: ${reason}`, () =>
      Effect.gen(function*() {
        let calls = 0
        const http = HttpClient.make((request) => {
          const reply = responses[calls++ % responses.length]
          if (reply === "down") return Effect.fail(new HttpClientError.HttpClientError({ reason: new HttpClientError.TransportError({ request, description: "private" }) }))
          return Effect.succeed(json(request, typeof reply === "number" ? reply : 200, reply))
        })
        const tally = yield* sample({ name: "test", weight: 1, sample: makeTableSample()(filter) }, 2, fresh()).pipe(Effect.provide(layer(http)))
        assert.strictEqual(tally.tried, 0)
        assert.strictEqual(calls, 2 * responses.length)
        assert.deepStrictEqual(tally.drawMisses, { [reason]: 2 })
      }))
  }

  it.effect("keeps a recovered draw in a partial sample and resets counts for the next stratum", () =>
    Effect.gen(function*() {
      const row = { ...unusable, postcode: "0000ZZ", huisnummer: 1 }
      const replies = [page(0), 503, page(1), page(1, [row]), page()]
      const upstream = at("up")
      const http = HttpClient.make((request, url) => {
        if (!url.searchParams.has("afvalwijzerAfvalkalenderFrequentie")) return upstream.http.execute(request)
        const reply = replies.shift()
        return Effect.succeed(json(request, reply === 503 ? 503 : 200, reply))
      })
      const draw = makeTableSample()
      const run = (n: number) => sample({ name: "test", weight: 1, sample: draw(filter) }, n, fresh()).pipe(Effect.provide(layer(http)))
      const partial = yield* run(2)
      assert.strictEqual(partial.tried, 1)
      assert.deepStrictEqual(partial.drawMisses, { zeroMatches: 1 })
      assert.deepStrictEqual((yield* run(1)).drawMisses, { missingCount: 1 })
      assert.deepStrictEqual(replies, [])
    }))

  for (const status of [403, 429]) {
    it.effect(`stops on HTTP ${status} across strata`, () =>
      Effect.gen(function*() {
        let calls = 0
        const http = HttpClient.make((request) => {
          calls++
          return Effect.succeed(json(request, status, {}))
        })
        const draw = makeTableSample()
        for (const query of [filter, { afvalwijzerPerXWeken: "4" }]) {
          const error = yield* Effect.flip(draw(query)(2, () => {}).pipe(Effect.provideService(HttpClient.HttpClient, http)))
          assert.strictEqual(error.status, status)
        }
        assert.strictEqual(calls, 1)
      }))
  }
})
