/**
 * The ROVA live test's stop (`LiveRefusal`), offline: one host, www.rova.nl, for the SDK, the oracle and the GRIP
 * diagnostics, stopped after its first 403 or 429 or three homes in a row it could not be reached for, the homes
 * asked two at a time. ROVA's ordinary refusals of one address never stop it: GRIP refusing a home ROVA knows (500
 * `ADDRESS_INVALID`, the SDK's `addressGone` on `grip:`) and an address outside ROVA's area (500
 * `adres_niet_in_werkgebied`) are answers, and reset the count. Once stopped, a sample draws and asks nothing, a
 * watch's probe asks nothing, and every home wanted fails. Runs the live test's own `sample`, the real SDK and
 * Calendar over an in-memory ROVA (its `Testing.respond`) and PDOK; "now" from TestClock. The live test's default
 * latch has a case of its own, the only one that uses it. Only 0000ZZ, Teststraat, Testdorp.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Calendar, CollectorUnavailable, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import { LiveRefusal, LiveSample } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientError from "effect/http/HttpClientError"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import { TestClock } from "effect/testing"
import { readFileSync } from "node:fs"
import { Registry, Rova, Testing, toCollector } from "../src/index.ts"
import { HostStopped, hostLatch, ownAnswer, sample, watched } from "./liveClassify.ts"

// The shared sampler's draws: a fixed seed, so no test prints a random one.
process.env["KLIKO_LIVE_SEED"] ??= "1"

const NAME = "ROVA at www.rova.nl"
const zwolle = Registry.registry.served.find((s) => s.municipality.code === "0193")!.municipality

/**
 * How the host answers: normally; 403 or 429 to everything; no connection; GRIP refusing every home (500
 * `ADDRESS_INVALID`); every address outside ROVA's area (500 `adres_niet_in_werkgebied`); or only the live test's own
 * requests (no SDK user agent: the oracle and the diagnostics) refused or hanging. `gripThenRefused`: GRIP refuses the
 * SDK's request, and the diagnostics asking again are refused. `gripForbidden`, `gripDown`: only GRIP answers 403, or
 * cannot be reached.
 */
type Mode = "up" | "refuses" | "throttles" | "down" | "gripRefuses" | "outsideArea" | "oracleRefuses" | "oracleHangs" | "gripThenRefused" | "gripForbidden" | "gripDown"

const json = (request: Parameters<Parameters<typeof HttpClient.make>[0]>[0], status: number, body: unknown) =>
  HttpClientResponse.fromWeb(request, new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }))

/** PDOK holding four addresses, every row 0000ZZ `house` (1: a home with a calendar; 9: one ROVA does not know). */
const at = (mode: Mode, house = 1) => {
  const state = { mode, house, asked: 0, pdok: 0, own: 0 }
  const http = HttpClient.make((request, url) => {
    if (url.hostname.endsWith("pdok.nl")) {
      state.pdok += 1
      const docs = url.searchParams.get("rows") === "0" ? [] : [{ postcode: "0000ZZ", huisnummer: state.house }]
      return Effect.succeed(json(request, 200, { response: { numFound: 4, start: Number(url.searchParams.get("start")), docs } }))
    }
    state.asked += 1
    const own = !(request.headers["user-agent"] ?? "").startsWith("kliko-rova")
    if (own) state.own += 1
    const m = state.mode
    const grip = url.pathname === "/api/my-rova/grip/location"
    if (m === "gripForbidden" && grip) return Effect.succeed(json(request, 403, { status: 403 }))
    if (m === "gripDown" && grip) return Effect.fail(new HttpClientError.HttpClientError({ reason: new HttpClientError.TransportError({ request, description: "refused" }) }))
    if (m === "refuses" || ((m === "oracleRefuses" || m === "gripThenRefused") && own)) return Effect.succeed(json(request, 403, { status: 403 }))
    if (m === "throttles") return Effect.succeed(json(request, 429, { status: 429 }))
    if (m === "oracleHangs" && own) return Effect.never
    if (m === "down") return Effect.fail(new HttpClientError.HttpClientError({ reason: new HttpClientError.TransportError({ request, description: "refused" }) }))
    if ((m === "gripRefuses" || m === "gripThenRefused") && url.pathname === "/api/my-rova/grip/location") {
      return Effect.succeed(json(request, 500, { error: "Invalid address", code: "ADDRESS_INVALID" }))
    }
    if (m === "outsideArea" && url.pathname === "/api/address") return Effect.succeed(json(request, 500, { status: 500, error: "adres_niet_in_werkgebied" }))
    return Testing.respond(Testing.defaultRova)(request, url)
  })
  return { state, http }
}

const sdkLayer = (http: HttpClient.HttpClient) => Rova.layerWith({}).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, http)))

const layer = (http: HttpClient.HttpClient) =>
  Calendar.layer(Effect.map(Effect.service(Rova), (api) => Arr.of(toCollector(Registry.registry, api)))).pipe(
    Layer.provide(ResponseCache.layerNone),
    Layer.provide(CoreTesting.layerLocator({ "0000ZZ": [zwolle] })),
    Layer.provideMerge(sdkLayer(http)),
    Layer.merge(Layer.succeed(HttpClient.HttpClient, http))
  )

/** `homes` homes sampled in Zwolle, run to the end on TestClock, through `latch` (the live test's own when absent). */
const sampled = (homes: number, http: HttpClient.HttpClient, latch?: LiveRefusal.Latch) =>
  Effect.gen(function*() {
    const fiber = yield* Effect.forkChild(sample("0193", homes, () => {}, latch).pipe(Effect.provide(layer(http))))
    for (const _ of Arr.range(1, 160)) yield* TestClock.adjust("30 seconds")
    return yield* Fiber.join(fiber)
  })

const setUp = Effect.gen(function*() {
  yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-20T11:00:00Z")))
  yield* LiveSample.resetRefusal
})

const fresh = () => LiveRefusal.makeLatch(NAME)
const isNetwork = (f: string) => /^failed:network: /.test(f)

describe("ROVA's live test stops its one host, never for one address ROVA refuses", () => {
  it.effect("the live test's own latch: a 403 stops the host, and a later sample asks nothing", () =>
    Effect.gen(function*() {
      yield* setUp
      const { state, http } = at("refuses")
      const first = yield* sampled(4, http)
      assert.match(first.failed[0] ?? "", /^failed:refused: .*HTTP 403\b/)
      const asked = state.asked
      assert.isAtMost(asked, 2, "at most the two homes under way asked")
      const later = yield* sampled(30, http)
      assert.deepStrictEqual([later.tried, later.failed], [30, Arr.makeBy(30, () => LiveRefusal.stoppedAfter(NAME, 403))])
      assert.strictEqual(state.asked, asked)
      assert.isTrue(hostLatch.refused())
    }))

  it.effect.each([["refuses", 403, 1], ["throttles", 429, 4]] as const)("a host that %s (%i) is stopped at its first lookup; homes under way fail, no more is asked", ([mode, status, perLookup]) =>
    Effect.gen(function*() {
      yield* setUp
      const { state, http } = at(mode)
      const homes = yield* sampled(4, http, fresh())
      assert.strictEqual(homes.failed.length, 4)
      const own = Arr.filter(homes.failed, (f) => LiveRefusal.isRefusal(f) && !f.includes("stopped"))
      assert.isTrue(own.length >= 1 && own.length <= 2, homes.failed.join("; "))
      assert.deepStrictEqual(homes.failed.slice(own.length), Arr.makeBy(4 - own.length, () => LiveRefusal.stoppedAfter(NAME, status)))
      // The SDK tries a 429 again within the one lookup itself (`Upstream`); a 403 it does not.
      assert.strictEqual(state.asked, own.length * perLookup)
    }))

  it.effect.each(["gripRefuses", "outsideArea"] as const)("ROVA refusing one address (%s) is an answer: no home is stopped however many in a row, and the count resets", (mode) =>
    Effect.gen(function*() {
      yield* setUp
      const { state, http } = at(mode)
      const latch = fresh()
      const homes = yield* sampled(6, http, latch)
      assert.strictEqual(homes.failed.length, 6, "each home fails on its own refusal")
      assert.isFalse(Arr.some(homes.failed, (f) => f.includes("stopped") || LiveRefusal.isRefusal(f) || LiveRefusal.unreachableOf(f) !== undefined), homes.failed.join("; "))
      assert.isFalse(latch.halted())
      // And it resets: two unreachable homes, the refused one, two more, and the host still runs.
      state.mode = "down"
      yield* sampled(2, http, latch)
      state.mode = mode
      yield* sampled(1, http, latch)
      state.mode = "down"
      yield* sampled(2, http, latch)
      assert.isFalse(latch.halted())
    }))

  it.effect("GRIP's refusal is still diagnosed (the address endpoint and the year's calendar asked), and counted", () =>
    Effect.gen(function*() {
      yield* setUp
      const { http } = at("gripRefuses")
      const homes = yield* sampled(1, http, fresh())
      assert.match(homes.failed[0] ?? "", /^failed:addressGone: grip: .*\(address invalid, yet the address endpoint knows it\)/)
      assert.deepStrictEqual(homes.gripRefused, { published: 1, unpublished: 0, unread: 0 })
    }))

  it.effect("a diagnostic ROVA refuses stops the host: the home's second try finds it stopped, and no more is asked", () =>
    Effect.gen(function*() {
      yield* setUp
      const { state, http } = at("gripThenRefused")
      const latch = fresh()
      const homes = yield* sampled(3, http, latch)
      assert.isTrue(latch.refused())
      assert.deepStrictEqual(homes.failed, Arr.makeBy(3, () => LiveRefusal.stoppedAfter(NAME, 403)))
      const asked = state.asked
      const later = yield* sampled(2, http, latch)
      assert.deepStrictEqual(later.failed, Arr.makeBy(2, () => LiveRefusal.stoppedAfter(NAME, 403)))
      assert.strictEqual(state.asked, asked)
    }))

  it.effect.each([["gripForbidden", /^failed:refused: grip: HTTP 403\b/], ["gripDown", /^failed:network: grip: /]] as const)("GRIP's own %s is the home's outcome as it is: no diagnostic asks the host again", ([mode, outcome]) =>
    Effect.gen(function*() {
      yield* setUp
      const { state, http } = at(mode)
      const homes = yield* sampled(1, http, fresh())
      assert.match(homes.failed[0] ?? "", outcome)
      assert.strictEqual(state.own, 0, "neither the diagnostics nor the oracle asked")
    }))

  it.effect("three homes in a row unreachable stop the host; a later sample draws and asks nothing", () =>
    Effect.gen(function*() {
      yield* setUp
      const { state, http } = at("down")
      const latch = fresh()
      yield* sampled(2, http, latch)
      assert.isFalse(latch.halted(), "two in a row")
      const next = yield* sampled(4, http, latch)
      const own = Arr.filter(next.failed, isNetwork).length
      assert.isTrue(own >= 1 && own <= 2, next.failed.join("; "))
      assert.deepStrictEqual(next.failed.slice(own), Arr.makeBy(4 - own, () => LiveRefusal.unreachableAfter(NAME, "network")))
      const before = { asked: state.asked, pdok: state.pdok }
      const later = yield* sampled(6, http, latch)
      assert.deepStrictEqual(later.failed, Arr.makeBy(6, () => LiveRefusal.unreachableAfter(NAME, "network")))
      assert.deepStrictEqual({ asked: state.asked, pdok: state.pdok }, before)
    }))

  it.effect("the oracle's own 403 stops the host, worded as a refusal", () =>
    Effect.gen(function*() {
      yield* setUp
      const { http } = at("oracleRefuses")
      const homes = yield* sampled(3, http, fresh())
      assert.strictEqual(homes.failed[0], "failed:refused: oracle: HTTP 403")
      assert.include(homes.failed, LiveRefusal.stoppedAfter(NAME, 403))
    }))

  it.effect("an oracle request that hangs times out, and three such homes stop the host", () =>
    Effect.gen(function*() {
      yield* setUp
      const { http } = at("oracleHangs")
      const latch = fresh()
      const homes = yield* sampled(5, http, latch)
      assert.isTrue(latch.halted())
      assert.isTrue(Arr.every(homes.failed, (f) => f === "failed:timeout: oracle: no answer within 30 seconds" || f === LiveRefusal.unreachableAfter(NAME, "timeout")), homes.failed.join("; "))
    }))

  it.effect("an own-answer or excluded lookup: AddressNotFound is an answer, a refusal stops the host, and once stopped nothing is asked", () =>
    Effect.gen(function*() {
      yield* setUp
      const { state, http } = at("up")
      const latch = fresh()
      const lookup = () =>
        Effect.gen(function*() {
          const query = yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: "9" }))
          return yield* ownAnswer(toCollector(Registry.registry, yield* Rova).findAddresses(query), latch)
        }).pipe(Effect.provide(sdkLayer(http)))
      assert.strictEqual(yield* lookup(), "AddressNotFound")
      state.mode = "refuses"
      assert.match(yield* lookup(), /^failed:refused: .*HTTP 403\b/)
      const before = state.asked
      assert.strictEqual(yield* lookup(), LiveRefusal.stoppedAfter(NAME, 403))
      assert.strictEqual(state.asked, before)
    }))

  it.effect("a watch's probe (`watched`): its refusal stops the host, its answer resets the count, and once stopped it asks nothing", () =>
    Effect.gen(function*() {
      const latch = fresh()
      const refused = new CollectorUnavailable({ collector: "ROVA", transient: false, reason: "refused", detail: "address: HTTP 403" })
      const down = new CollectorUnavailable({ collector: "ROVA", transient: true, reason: "network", detail: "address: network" })
      let probes = 0
      const probe = (result: Effect.Effect<string, CollectorUnavailable>) => watched(Effect.suspend(() => { probes += 1; return result }), latch)
      yield* Effect.flip(probe(Effect.fail(down)))
      yield* Effect.flip(probe(Effect.fail(down)))
      assert.strictEqual(yield* probe(Effect.succeed("notYet")), "notYet")
      yield* Effect.flip(probe(Effect.fail(down)))
      assert.isFalse(latch.halted(), "the answer reset the count")
      assert.strictEqual((yield* Effect.flip(probe(Effect.fail(refused))))._tag, "CollectorUnavailable", "the probe's own failure is unchanged")
      assert.isTrue(latch.refused())
      const before = probes
      assert.instanceOf(yield* Effect.flip(probe(Effect.succeed("notYet"))), HostStopped)
      assert.strictEqual(probes, before, "nothing asked once stopped")
    }))

  it.effect("while the host answers, nothing changes: every home asked, none stopped", () =>
    Effect.gen(function*() {
      yield* setUp
      const { http } = at("up")
      const latch = fresh()
      const homes = yield* sampled(4, http, latch)
      assert.deepStrictEqual([homes.tried, homes.failed, homes.nextYear, homes.sameDaysAsPublished], [4, [], 4, 4])
      assert.isFalse(latch.halted())
    }))
})

describe("the live test asks ROVA through the host's latch", () => {
  const live = readFileSync(new URL("./live.test.ts", import.meta.url), "utf8")
  const classify = readFileSync(new URL("./liveClassify.ts", import.meta.url), "utf8")
  it("samples through `sample`'s default latch, its own answers and excluded lookups through `ownAnswer`, the watch through `watched`", () => {
    assert.include(live, "(progress: (sofar: Tally) => void) => sample(code, samples, progress),")
    assert.strictEqual(live.split("yield* ownAnswer((yield* collector).findAddresses(query))").length - 1, 2)
    assert.include(live, "Effect.flatMap((query) => ownAnswer(collector.findAddresses(query))),")
    assert.include(live, "probe: (home) =>\n          watched(Effect.orDie(Address.toQuery(home.input)).pipe(")
    assert.notInclude(live, "LiveSample.randomAddresses")
    assert.include(classify, "latch.ask(classify(s, seen, fidelity, early, stopped, homes[i] ?? GripDiagnostic.slot(), latch)), tallyOf, progress, 2)")
  })
})
