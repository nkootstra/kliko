/**
 * The Circulus live test's stop (`LiveRefusal`), offline: one host, mijn.circulus.nl, for the SDK and the oracle,
 * stopped after its first 403 or 429 or three homes in a row it could not be reached for, the homes asked two at a
 * time. Any answer resets the count: a calendar, Circulus's "unknown address", and an export the oracle cannot read.
 * Once stopped, a sample draws and asks nothing, and every home it wanted fails. Runs the live test's own `sample`,
 * the real SDK and Calendar over an in-memory Circulus (its `Testing.respond`) and PDOK; "now" from TestClock. The
 * live test's default latch has a case of its own, the only one that uses it. Only 0000ZZ, Teststraat, Testdorp.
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
import { TestClock } from "effect/testing"
import { readFileSync } from "node:fs"
import { Circulus, Registry, Testing, toCollector } from "../src/index.ts"
import { hostLatch, ownAnswer, sample } from "./liveClassify.ts"

// The shared sampler's draws: a fixed seed, so no test prints a random one.
process.env["KLIKO_LIVE_SEED"] ??= "1"

const NAME = "Circulus at mijn.circulus.nl"
const apeldoorn = Registry.registry.served.find((s) => s.municipality.code === "0200")!.municipality

/**
 * How the host answers: normally; 403 or 429 to everything; no connection; or only the oracle's own requests (its
 * own user agent, not the SDK's) refused (all of them, or only the export), hanging, or given an export that is not a
 * calendar.
 */
type Mode = "up" | "refuses" | "throttles" | "down" | "oracleRefuses" | "oracleExportRefuses" | "oracleHangs" | "oracleUnreadable"

/** PDOK holding four addresses, every row 0000ZZ `house` (2: a home with a calendar; 9: one Circulus does not know). */
const at = (mode: Mode, house = 2) => {
  const state = { mode, house, asked: 0, pdok: 0 }
  const http = HttpClient.make((request, url) => {
    if (url.hostname.endsWith("pdok.nl")) {
      state.pdok += 1
      const docs = url.searchParams.get("rows") === "0" ? [] : [{ postcode: "0000ZZ", huisnummer: state.house }]
      const body = JSON.stringify({ response: { numFound: 4, start: Number(url.searchParams.get("start")), docs } })
      return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(body, { status: 200, headers: { "content-type": "application/json" } })))
    }
    state.asked += 1
    const oracle = !(request.headers["user-agent"] ?? "").startsWith("kliko-circulus")
    const m = state.mode
    if (m === "refuses" || (m === "oracleRefuses" && oracle)) return Effect.succeed(HttpClientResponse.fromWeb(request, new Response("No", { status: 403 })))
    if (m === "throttles") return Effect.succeed(HttpClientResponse.fromWeb(request, new Response("Slow down", { status: 429 })))
    if (m === "oracleExportRefuses" && oracle && url.pathname === "/afvalkalender.ics") return Effect.succeed(HttpClientResponse.fromWeb(request, new Response("No", { status: 403 })))
    if (m === "oracleHangs" && oracle) return Effect.never
    if (m === "oracleUnreadable" && oracle && url.pathname === "/afvalkalender.ics") {
      return Effect.succeed(HttpClientResponse.fromWeb(request, new Response("<html>", { status: 200, headers: { "content-type": "text/html" } })))
    }
    if (m === "down") return Effect.fail(new HttpClientError.HttpClientError({ reason: new HttpClientError.TransportError({ request, description: "refused" }) }))
    return Testing.respond(Testing.defaultHomes)(request, url)
  })
  return { state, http }
}

const layer = (http: HttpClient.HttpClient) =>
  Calendar.layer(Effect.map(Effect.service(Circulus), (api) => Arr.of(toCollector(Registry.registry, api)))).pipe(
    Layer.provide(ResponseCache.layerNone),
    Layer.provide(CoreTesting.layerLocator({ "0000ZZ": [apeldoorn] })),
    Layer.provideMerge(Circulus.layerWith({}).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, http)))),
    Layer.merge(Layer.succeed(HttpClient.HttpClient, http))
  )

/** `homes` homes sampled in Apeldoorn, run to the end on TestClock, through `latch` (the live test's own when absent). */
const sampled = (homes: number, http: HttpClient.HttpClient, latch?: LiveRefusal.Latch) =>
  Effect.gen(function*() {
    const fiber = yield* Effect.forkChild(sample("0200", homes, () => {}, latch).pipe(Effect.provide(layer(http))))
    for (const _ of Arr.range(1, 160)) yield* TestClock.adjust("30 seconds")
    return yield* Fiber.join(fiber)
  })

const setUp = Effect.gen(function*() {
  yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-20T11:00:00Z")))
  yield* LiveSample.resetRefusal
})

const fresh = () => LiveRefusal.makeLatch(NAME)
const isNetwork = (f: string) => /^failed:network: /.test(f)

describe("Circulus's live test stops its one host", () => {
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
      const latch = fresh()
      const homes = yield* sampled(4, http, latch)
      assert.strictEqual(homes.failed.length, 4, "every home is counted as failed")
      const own = Arr.filter(homes.failed, (f) => LiveRefusal.isRefusal(f) && !f.includes("stopped"))
      assert.isTrue(own.length >= 1 && own.length <= 2, homes.failed.join("; "))
      assert.deepStrictEqual(homes.failed.slice(own.length), Arr.makeBy(4 - own.length, () => LiveRefusal.stoppedAfter(NAME, status)))
      // The SDK tries a 429 again within the one lookup itself (`Upstream`); a 403 it does not.
      assert.strictEqual(state.asked, own.length * perLookup)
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
      // Two at a time: the home under way beside the third still fails on its own network failure.
      assert.isTrue(own >= 1 && own <= 2, next.failed.join("; "))
      assert.deepStrictEqual(next.failed.slice(own), Arr.makeBy(4 - own, () => LiveRefusal.unreachableAfter(NAME, "network")))
      const before = { asked: state.asked, pdok: state.pdok }
      const later = yield* sampled(6, http, latch)
      assert.deepStrictEqual(later.failed, Arr.makeBy(6, () => LiveRefusal.unreachableAfter(NAME, "network")))
      assert.deepStrictEqual({ asked: state.asked, pdok: state.pdok }, before, "nothing drawn, nothing asked")
    }))

  it.effect("any answer resets the count: an unknown home, and an export the oracle cannot read", () =>
    Effect.gen(function*() {
      yield* setUp
      const { state, http } = at("down")
      const latch = fresh()
      const one = (mode: Mode, house = 2) => {
        state.mode = mode
        state.house = house
        return sampled(1, http, latch)
      }
      yield* one("down")
      yield* one("down")
      assert.deepStrictEqual((yield* one("up", 9)).failed, [], "Circulus's unknown address is an answer")
      yield* one("down")
      yield* one("down")
      assert.isFalse(latch.halted(), "two in a row after the unknown home")
      assert.deepStrictEqual((yield* one("oracleUnreadable")).failed, ["failed:oracle the export is a calendar"])
      yield* one("down")
      yield* one("down")
      assert.isFalse(latch.halted(), "two in a row after the unreadable export")
      yield* one("down")
      assert.isTrue(latch.halted())
    }))

  // The export's answer is never read as JSON, so only the oracle's own status check words its 403 as a refusal.
  it.effect.each(["oracleRefuses", "oracleExportRefuses"] as const)("the oracle's own 403 (%s) stops the host, as a refusal the summary files under refused", (mode) =>
    Effect.gen(function*() {
      yield* setUp
      const { http } = at(mode)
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

  it.effect("an own-answer lookup: AddressNotFound is an answer, a refusal stops the host, and once stopped nothing is asked", () =>
    Effect.gen(function*() {
      yield* setUp
      const { state, http } = at("up")
      const latch = fresh()
      const lookup = () =>
        Effect.gen(function*() {
          const query = yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: "9" }))
          return yield* ownAnswer(toCollector(Registry.registry, yield* Circulus).findAddresses(query), latch)
        }).pipe(Effect.provide(Circulus.layerWith({}).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, http)))))
      assert.strictEqual(yield* lookup(), "AddressNotFound")
      state.mode = "refuses"
      assert.match(yield* lookup(), /^failed:refused: .*HTTP 403\b/)
      const before = state.asked
      assert.strictEqual(yield* lookup(), LiveRefusal.stoppedAfter(NAME, 403))
      assert.strictEqual(state.asked, before)
    }))

  it.effect("while the host answers, nothing changes: every home asked, none stopped", () =>
    Effect.gen(function*() {
      yield* setUp
      const { http } = at("up")
      const latch = fresh()
      const homes = yield* sampled(4, http, latch)
      // The fake's export names its streams by code, so its days are compared but never "the same" (`differentDays`).
      assert.deepStrictEqual([homes.tried, homes.failed, homes.nextYear], [4, [], 4])
      assert.isFalse(latch.halted())
    }))
})

describe("the live test asks Circulus through the host's latch", () => {
  const live = readFileSync(new URL("./live.test.ts", import.meta.url), "utf8")
  const classify = readFileSync(new URL("./liveClassify.ts", import.meta.url), "utf8")
  it("samples through `sample`'s default latch, and its own answers through `ownAnswer`", () => {
    assert.include(live, "(progress: (sofar: Tally) => void) => sample(municipality.code, samples, progress),")
    assert.strictEqual(live.split("yield* ownAnswer((yield* collector).findAddresses(query))").length - 1, 2)
    assert.notInclude(live, "LiveSample.randomAddresses")
    assert.include(classify, "LiveSample.judgeEach(sampled, (s) => latch.ask(classify(s, seen, fidelity, unmatched, stopped, api)), tallyOf, progress, 2)")
  })
})
