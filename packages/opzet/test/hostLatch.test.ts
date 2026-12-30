/**
 * The live test's stop per host (`latchOf`, `LiveRefusal`), offline: a host that refuses (403 or 429), drops every
 * packet, or whose oracle requests fail that way is stopped after its first refusal or three homes in a row it could
 * not be reached for; every other host keeps all its homes. Any answer resets the count. Through the live test's own
 * `sample`, the real SDK and Calendar, in-memory PDOK draws and in-memory deployments; "now" from TestClock. Only
 * 0000ZZ, Teststraat, Testdorp.
 */
import { assert, describe, it } from "@effect/vitest"
import { Calendar, ResponseCache, Testing as CoreTesting } from "@kliko/core"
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
import * as Schema from "effect/Schema"
import { TestClock } from "effect/testing"
import { collectorsFor, Deployment, Opzet, Testing } from "../src/index.ts"
import { dar, firstServed, hvc } from "./helpers.ts"
import { sample } from "./liveClassify.ts"

// The shared sampler's draws: a fixed seed, so no test prints a random one.
process.env["KLIKO_LIVE_SEED"] ??= "1"

/**
 * How HVC's host answers: normally, 403 to everything, no connection, or only its oracle requests refused, hanging or
 * answered with JSON the oracle cannot read.
 */
type Mode = "up" | "refuses" | "down" | "oracleRefuses" | "oracleHangs" | "oracleUnreadable"

const darData: Testing.FakeDeployment = {
  ...Testing.defaultData,
  host: dar.host,
  addresses: Arr.map(Testing.defaultData.addresses, (a) => ({ ...a, gemeenteId: Number(firstServed(dar).code) }))
}

/**
 * PDOK holding four addresses, every row 0000ZZ 1; HVC's host (or `refusing`, a host of the test's own) as `mode.now`
 * says, Dar's always up; requests per host.
 */
const client = (mode: { now: Mode }, asked: Record<string, number>, refusing: string = hvc.host) =>
  HttpClient.make((request, url) => {
    if (url.hostname.endsWith("pdok.nl")) {
      const docs = url.searchParams.get("rows") === "0" ? [] : [{ postcode: "0000ZZ", huisnummer: 1 }]
      const body = JSON.stringify({ response: { numFound: 4, start: Number(url.searchParams.get("start")), docs } })
      return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(body, { status: 200, headers: { "content-type": "application/json" } })))
    }
    asked[url.origin] = (asked[url.origin] ?? 0) + 1
    // The SDK sends its user agent; the oracle's own requests send none.
    const oracle = request.headers["user-agent"] === undefined
    if (url.origin === refusing) {
      if (mode.now === "oracleUnreadable" && oracle) return Effect.succeed(Testing.jsonResponse(request, 200, { unreadable: true }))
      if (mode.now === "refuses" || (mode.now === "oracleRefuses" && oracle)) return Effect.succeed(Testing.textResponse(request, 403, "Forbidden"))
      if (mode.now === "oracleHangs" && oracle) return Effect.never
      if (mode.now === "down") {
        return Effect.fail(new HttpClientError.HttpClientError({ reason: new HttpClientError.TransportError({ request, description: "connection refused" }) }))
      }
    }
    return Testing.respond([Testing.defaultData, darData])(request, url)
  })

/** The live test's stack for one deployment's municipality, over the client above. */
const layer = (deployment: Deployment.Deployment, http: HttpClient.HttpClient) =>
  Calendar.layer(collectorsFor([deployment])).pipe(
    Layer.provide(Opzet.layerWith({}).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, http)))),
    Layer.provide(ResponseCache.layerNone),
    Layer.provide(CoreTesting.layerLocator({ "0000ZZ": [firstServed(deployment)] })),
    Layer.merge(Layer.succeed(HttpClient.HttpClient, http))
  )

/** Runs a sample to the end on TestClock. */
const toEnd = <A, E>(sampling: Effect.Effect<A, E>) =>
  Effect.gen(function*() {
    const fiber = yield* Effect.forkChild(sampling)
    // Every wait: the SDK's retries and timeouts, the second try of a failed home, the oracle's limit.
    for (let i = 0; i < 40; i++) yield* TestClock.adjust("30 seconds")
    return yield* Fiber.join(fiber)
  })

/** `homes` homes sampled at a deployment through its host's latch from `latches`, run to the end on TestClock. */
const sampled = (
  deployment: Deployment.Deployment,
  homes: number,
  http: HttpClient.HttpClient,
  latches: (host: string) => LiveRefusal.Latch
) =>
  toEnd(
    sample(deployment, firstServed(deployment), homes, Option.none(), () => {}, latches(deployment.host)).pipe(Effect.provide(layer(deployment, http)))
  )

const setUp = (mode: Mode) =>
  Effect.gen(function*() {
    yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-20T11:00:00Z")))
    yield* LiveSample.resetRefusal
    const state = { now: mode }
    const asked: Record<string, number> = {}
    const latches = LiveRefusal.makeLatches((host) => `Opzet at ${new URL(host).hostname}`)
    return { state, asked, http: client(state, asked), latches }
  })

const HVC = `Opzet at ${new URL(hvc.host).hostname}`

describe("Opzet's live test stops a host, never the others", () => {
  it.effect("a 403 stops that host after one request; the other host keeps every home", () =>
    Effect.gen(function*() {
      const { asked, http, latches } = yield* setUp("refuses")
      const refused = yield* sampled(hvc, 4, http, latches)
      assert.strictEqual(refused.tried, 4)
      assert.match(refused.failed[0] ?? "", /^failed:refused: .*\bHTTP 403\b/)
      assert.deepStrictEqual(refused.failed.slice(1), Arr.makeBy(3, () => LiveRefusal.stoppedAfter(HVC, 403)))
      assert.strictEqual(asked[hvc.host], 1, "the refused home's second try and every later home ask nothing")
      const other = yield* sampled(dar, 4, http, latches)
      assert.deepStrictEqual([other.tried, other.failed, other.sameDaysAsPublished, other.sameTypesAsPublished], [4, [], 4, 4])
    }))

  it.effect("three homes in a row unreachable stop that host; the other host keeps every home", () =>
    Effect.gen(function*() {
      const { asked, http, latches } = yield* setUp("down")
      const down = yield* sampled(hvc, 5, http, latches)
      assert.strictEqual(down.tried, 5)
      assert.isTrue(Arr.every(down.failed.slice(0, 3), (f) => /^failed:network: /.test(f)), down.failed.join("; "))
      assert.deepStrictEqual(down.failed.slice(3), Arr.makeBy(2, () => LiveRefusal.unreachableAfter(HVC, "network")))
      const before = asked[hvc.host]
      const other = yield* sampled(dar, 3, http, latches)
      assert.deepStrictEqual([other.tried, other.failed], [3, []])
      assert.strictEqual(asked[hvc.host], before, "nothing more asked of the stopped host")
    }))

  it.effect("any answer resets the count: two unreachable homes, one that answers, two more, and the host still runs", () =>
    Effect.gen(function*() {
      const { state, http, latches } = yield* setUp("down")
      yield* sampled(hvc, 2, http, latches)
      state.now = "up"
      const answered = yield* sampled(hvc, 1, http, latches)
      assert.deepStrictEqual(answered.failed, [])
      state.now = "down"
      const again = yield* sampled(hvc, 2, http, latches)
      assert.isFalse(latches(hvc.host).halted(), "two in a row after an answer, not three")
      assert.isTrue(Arr.every(again.failed, (f) => /^failed:network: /.test(f)))
      yield* sampled(hvc, 1, http, latches)
      assert.isTrue(latches(hvc.host).halted(), "the third in a row stops it")
    }))

  it.effect("the oracle's own refusal stops the host too, named as the oracle's", () =>
    Effect.gen(function*() {
      const { http, latches } = yield* setUp("oracleRefuses")
      const refused = yield* sampled(hvc, 3, http, latches)
      assert.deepStrictEqual(refused.failed, ["failed:refused: oracle: HTTP 403", ...Arr.makeBy(2, () => LiveRefusal.stoppedAfter(HVC, 403))])
      assert.deepStrictEqual((yield* sampled(dar, 2, http, latches)).failed, [])
    }))

  it.effect("an oracle request that hangs times out, and three such homes stop the host", () =>
    Effect.gen(function*() {
      const { http, latches } = yield* setUp("oracleHangs")
      const hung = yield* sampled(hvc, 4, http, latches)
      assert.deepStrictEqual(hung.failed, [
        ...Arr.makeBy(3, () => "failed:timeout: oracle: no answer within 30 seconds"),
        LiveRefusal.unreachableAfter(HVC, "timeout")
      ])
    }))

  it.effect("while every host answers, nothing changes: every home asked, none stopped", () =>
    Effect.gen(function*() {
      const { http, latches } = yield* setUp("up")
      const all = yield* sampled(hvc, 3, http, latches)
      assert.deepStrictEqual([all.tried, all.failed, all.sameDaysAsPublished], [3, [], 3])
      assert.isFalse(latches(hvc.host).halted())
    }))

  it.effect("an oracle answer it cannot read resets the count, like any answer", () =>
    Effect.gen(function*() {
      const { state, http, latches } = yield* setUp("down")
      yield* sampled(hvc, 2, http, latches)
      state.now = "oracleUnreadable"
      const unreadable = yield* sampled(hvc, 1, http, latches)
      assert.deepStrictEqual(unreadable.failed, ["failed:oracle unreadable"])
      state.now = "down"
      yield* sampled(hvc, 2, http, latches)
      assert.isFalse(latches(hvc.host).halted(), "two in a row after the unreadable answer, not three")
      yield* sampled(hvc, 1, http, latches)
      assert.isTrue(latches(hvc.host).halted())
    }))

  it.effect("the live test's own latch is the host's: a 403 in one municipality stops the next one of that host unasked", () =>
    Effect.gen(function*() {
      yield* setUp("up")
      // A host of this test's own, so the file's latches (`latchOf`) carry nothing in from, or out to, another case.
      const host = Schema.decodeSync(Deployment.Host)("https://default-latch.test")
      const own: Deployment.Deployment = { ...hvc, host }
      const [first, second] = own.served
      if (first === undefined || second === undefined) return assert.fail("HVC serves more than one municipality")
      const asked: Record<string, number> = {}
      const http = client({ now: "refuses" }, asked, host)
      // As live.test.ts calls it: no latch passed, so `sample` takes `latchOf(deployment)`.
      const atFirst = yield* toEnd(sample(own, first, 3).pipe(Effect.provide(layer(own, http))))
      const atSecond = yield* toEnd(sample(own, second, 3).pipe(Effect.provide(layer(own, http))))
      const name = `Opzet at ${new URL(host).hostname}`
      assert.match(atFirst.failed[0] ?? "", /^failed:refused: .*\bHTTP 403\b/)
      assert.deepStrictEqual([atSecond.tried, atSecond.failed], [3, Arr.makeBy(3, () => LiveRefusal.stoppedAfter(name, 403))])
      assert.strictEqual(asked[host], 1, "the second municipality asks the stopped host nothing")
      const other = yield* toEnd(sample(dar, firstServed(dar), 3).pipe(Effect.provide(layer(dar, http))))
      assert.deepStrictEqual([other.tried, other.failed, other.sameDaysAsPublished], [3, [], 3])
    }))
})
