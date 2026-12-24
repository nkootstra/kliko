/**
 * The live test's left-out count, offline: `sample` at the Woerden and Oudewater tenant over in-memory PDOK and
 * Ximmio. The oracle reads a home for Oudewater's left-out bins by the municipality Kliko routed it to, never the one
 * it was drawn in, so a postcode in both municipalities (routed as Woerden) cannot fail the night. A file of its own:
 * the sampler's draws are per test file. Only 0000ZZ, Teststraat, Testdorp.
 */
import { assert, describe, it } from "@effect/vitest"
import { Calendar, Municipality, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import { LiveSample } from "@kliko/pdok/testing"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import { TestClock } from "effect/testing"
import { collectorsFor, Tenant, Testing, Ximmio } from "../src/index.ts"
import { sample } from "./liveClassify.ts"

process.env["KLIKO_LIVE_SEED"] ??= "1"

const tenant = Tenant.tenants.find((t) => t.id === "woerdenoudewater")!
const oudewater = Municipality.make("0589", "Oudewater")
const woerden = Municipality.make("0632", "Woerden")

/** Paper through 2027 and Cyclus's last 2026 days: GREEN, GREY and PACKAGES left out of 2027. */
const data: Testing.FakeData = {
  host: tenant.host,
  companyCode: tenant.companyCode,
  addresses: [{ uniqueId: "1000000001", postCode: "0000ZZ", houseNumber: "1", street: "Teststraat", city: "Testdorp" }],
  calendars: {
    "1000000001": [
      { code: 1, text: "GREEN", dates: ["2026-12-04", "2026-12-18"] },
      { code: 10, text: "PACKAGES", dates: ["2026-12-14", "2026-12-28"] },
      { code: 0, text: "GREY", dates: ["2026-12-17", "2026-12-31"] },
      { code: 2, text: "PAPER", dates: ["2026-12-09", "2027-01-13", "2027-06-09", "2027-12-08"] }
    ]
  }
}

/** PDOK holding four addresses, every row 0000ZZ 1; the tenant's API the in-memory Ximmio. */
const client = HttpClient.make((request, url) => {
  if (!url.hostname.endsWith("pdok.nl")) return Testing.respond([data])(request, url)
  const docs = url.searchParams.get("rows") === "0" ? [] : [{ postcode: "0000ZZ", huisnummer: 1 }]
  const body = JSON.stringify({ response: { numFound: 4, start: Number(url.searchParams.get("start")), docs } })
  return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(body, { status: 200, headers: { "content-type": "application/json" } })))
})

const layer = (postCodeIn: ReadonlyArray<Municipality.Municipality>) =>
  Calendar.layer(collectorsFor([tenant])).pipe(
    Layer.provide(Ximmio.layerTest(data)),
    Layer.provide(ResponseCache.layerNone),
    Layer.provide(CoreTesting.layerLocator({ "0000ZZ": postCodeIn })),
    Layer.merge(Layer.succeed(HttpClient.HttpClient, client))
  )

const draw = (code: string) =>
  Effect.gen(function*() {
    yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-24T09:00:00Z")))
    yield* LiveSample.resetRefusal
    const tally = yield* sample(tenant, code, 3)
    return { tried: tally.tried, leftOut: tally.leftOut, leftOutWrong: tally.leftOutWrong, routedElsewhere: tally.routedElsewhere }
  })

describe("the live test's left-out bins, by the municipality Kliko routed the home to", () => {
  it.effect("counts an Oudewater home whose bins are left out, said by Kliko and found by the oracle", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* draw("0589"), { tried: 3, leftOut: 3, leftOutWrong: 0, routedElsewhere: 0 })
    }).pipe(Effect.provide(layer([oudewater]))))

  it.effect("counts a home drawn in Oudewater but routed as Woerden apart, and never as wrong", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* draw("0589"), { tried: 3, leftOut: 0, leftOutWrong: 0, routedElsewhere: 3 })
    }).pipe(Effect.provide(layer([woerden, oudewater]))))

  it.effect("names nothing in Woerden with the same calendar", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* draw("0632"), { tried: 3, leftOut: 0, leftOutWrong: 0, routedElsewhere: 0 })
    }).pipe(Effect.provide(layer([woerden]))))
})
