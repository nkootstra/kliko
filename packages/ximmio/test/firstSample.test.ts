/**
 * The live test's first sample, offline: `sample` hands over the counts of the homes judged so far after each one,
 * so a first sample cut off at its limit (`LiveSample.firstSample`) writes how far it got, marked incomplete.
 * A file of its own: the sampler's draws are per test file, so these never move the live test's draws for a served
 * municipality (`live.test.ts`). PDOK and the tenant are in-memory fakes; only 0000ZZ, Teststraat, Testdorp.
 */
import { assert, describe, it } from "@effect/vitest"
import { Calendar, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import { LiveSample } from "@kliko/pdok/testing"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import { TestClock } from "effect/testing"
import { collectors, Tenant, Testing, Ximmio } from "../src/index.ts"
import { sample, type SampleTally } from "./liveClassify.ts"

// The shared sampler's draws: a fixed seed, so no test prints a random one.
process.env["KLIKO_LIVE_SEED"] ??= "1"

const [tenant] = Tenant.tenants
const municipality = tenant.served[0]

/** PDOK holding four addresses, every row 0000ZZ 1; the tenant's API the in-memory Ximmio. */
const client = HttpClient.make((request, url) => {
  if (!url.hostname.endsWith("pdok.nl")) return Testing.respond([Testing.defaultData])(request, url)
  const docs = url.searchParams.get("rows") === "0" ? [] : [{ postcode: "0000ZZ", huisnummer: 1 }]
  const body = JSON.stringify({ response: { numFound: 4, start: Number(url.searchParams.get("start")), docs } })
  return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(body, { status: 200, headers: { "content-type": "application/json" } })))
})

const layer = Calendar.layer(collectors).pipe(
  Layer.provide(Ximmio.layerTest()),
  Layer.provide(ResponseCache.layerNone),
  Layer.provide(CoreTesting.layerLocator(municipality === undefined ? {} : { "0000ZZ": [municipality] })),
  Layer.merge(Layer.succeed(HttpClient.HttpClient, client))
)

describe("Ximmio's first sample hands over its counts home by home", () => {
  it.effect("after each home the counts of the homes judged so far, the last the sample's own", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-20T11:00:00Z")))
      yield* LiveSample.resetRefusal
      const seen: Array<SampleTally> = []
      const tally = yield* sample(tenant, municipality?.code ?? "", 3, (sofar) => seen.push(sofar))
      assert.deepStrictEqual(seen.map((t) => t.tried), [0, 1, 2, 3])
      assert.deepStrictEqual(seen.at(-1), tally)
      assert.strictEqual(tally.nextYear, 3, "the fake's home has next year's days, so the sample was really judged")
    }).pipe(Effect.provide(layer)))
})
