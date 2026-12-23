/**
 * The live test's first sample, offline: `sample` hands over the counts of the homes judged so far after each one,
 * so a first sample cut off at its limit (`LiveSample.firstSample`) writes how far it got, marked incomplete.
 * PDOK and the deployment are in-memory fakes; only 0000ZZ, Teststraat, Testdorp.
 */
import { assert, describe, it } from "@effect/vitest"
import { Calendar, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import { LiveSample } from "@kliko/pdok/testing"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import { TestClock } from "effect/testing"
import { collectorsFor, Opzet, Testing } from "../src/index.ts"
import { firstServed, hvc } from "./helpers.ts"
import { sample, type SampleTally } from "./liveClassify.ts"

// The shared sampler's draws: a fixed seed, so no test prints a random one.
process.env["KLIKO_LIVE_SEED"] ??= "1"

/** PDOK holding four addresses, every row 0000ZZ 1; the deployment's raw API answering after `delay` milliseconds. */
const client = (delay: number) =>
  HttpClient.make((request, url) => {
    if (!url.hostname.endsWith("pdok.nl")) return Effect.andThen(Effect.sleep(delay), Testing.respond([Testing.defaultData])(request, url))
    const docs = url.searchParams.get("rows") === "0" ? [] : [{ postcode: "0000ZZ", huisnummer: 1 }]
    const body = JSON.stringify({ response: { numFound: 4, start: Number(url.searchParams.get("start")), docs } })
    return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(body, { status: 200, headers: { "content-type": "application/json" } })))
  })

const layer = (delay: number) =>
  Calendar.layer(collectorsFor([hvc])).pipe(
    Layer.provide(Opzet.layerTest(Testing.defaultData)),
    Layer.provide(ResponseCache.layerNone),
    Layer.provide(CoreTesting.layerLocator({ "0000ZZ": [firstServed(hvc)] })),
    Layer.merge(Layer.succeed(HttpClient.HttpClient, client(delay)))
  )

const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))

describe("Opzet's first sample hands over its counts home by home", () => {
  it.effect("after each home the counts of the homes judged so far, the last the sample's own", () =>
    Effect.gen(function*() {
      yield* at("2026-12-20T11:00:00Z")
      yield* LiveSample.resetRefusal
      const seen: Array<SampleTally> = []
      const tally = yield* sample(hvc, firstServed(hvc), 3, Option.none(), (sofar) => seen.push(sofar))
      assert.deepStrictEqual(seen.map((t) => t.tried), [0, 1, 2, 3])
      assert.deepStrictEqual(seen.at(-1), tally)
      assert.strictEqual(tally.tried, 3)
    }).pipe(Effect.provide(layer(0))))

  it.effect("cut off at its limit, the line holds the homes judged so far, with every count a full sample has", () =>
    Effect.gen(function*() {
      yield* at("2026-12-20T11:00:00Z")
      yield* LiveSample.resetRefusal
      const lines: Array<Record<string, unknown>> = []
      const full = yield* sample(hvc, firstServed(hvc), 1, Option.none())
      // Each raw request to the deployment takes 20 s: six homes cannot all be judged in 180 s.
      const fiber = yield* Effect.forkChild(
        LiveSample.firstSample(6, LiveSample.firstLimit(6), (progress) => sample(hvc, firstServed(hvc), 6, Option.none(), progress).pipe(Effect.provide(layer(20_000))), (line) => lines.push(line))
      )
      yield* TestClock.adjust(LiveSample.firstLimit(6))
      yield* Effect.flip(Fiber.join(fiber))
      const [line] = lines
      assert.strictEqual(lines.length, 1)
      assert.deepStrictEqual([line?.["tried"], line?.["failed"], line?.["incomplete"], line?.["asked"]], [0, ["stopped: timeout"], "timeout", 6])
      const held: unknown = line?.["sofar"]
      const sofar: Record<string, unknown> = typeof held === "object" && held !== null ? Object.fromEntries(Object.entries(held)) : {}
      assert.deepStrictEqual(Object.keys(sofar), Object.keys(full))
      // The oracle asks four times a home (its streams and the calendars of 2026, 2027 and 2028), 80 s: two homes by 180 s.
      assert.strictEqual(sofar["tried"], 2, "the homes judged before the limit, not the one in hand")
    }).pipe(Effect.provide(layer(0))))
})
