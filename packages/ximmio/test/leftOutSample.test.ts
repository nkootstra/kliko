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
import * as Fiber from "effect/Fiber"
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

/**
 * PDOK holding four addresses, every row 0000ZZ 1; the tenant's API the in-memory Ximmio. The oracle's raw reads
 * come here too (the SDK's go to `Ximmio.layerTest`): with `failing`, those numbered in it answer 500 once.
 */
const clientOf = (failing: ReadonlyArray<number> = []) => {
  let oracleReads = 0
  return HttpClient.make((request, url) => {
    if (!url.hostname.endsWith("pdok.nl")) {
      oracleReads += 1
      if (failing.includes(oracleReads)) return Effect.succeed(Testing.jsonResponse(request, 500, {}))
      return Testing.respond([data])(request, url)
    }
    const docs = url.searchParams.get("rows") === "0" ? [] : [{ postcode: "0000ZZ", huisnummer: 1 }]
    const body = JSON.stringify({ response: { numFound: 4, start: Number(url.searchParams.get("start")), docs } })
    return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(body, { status: 200, headers: { "content-type": "application/json" } })))
  })
}

const layer = (postCodeIn: ReadonlyArray<Municipality.Municipality>, failing: ReadonlyArray<number> = []) =>
  Calendar.layer(collectorsFor([tenant])).pipe(
    Layer.provide(Ximmio.layerTest(data)),
    Layer.provide(ResponseCache.layerNone),
    Layer.provide(CoreTesting.layerLocator({ "0000ZZ": postCodeIn })),
    Layer.merge(Layer.succeed(HttpClient.HttpClient, clientOf(failing)))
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

  it.effect("counts a home whose last read fails once and answers on the retry once, in its days and where it was routed", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-24T09:00:00Z")))
      yield* LiveSample.resetRefusal
      // Drawn in Woerden, routed to Oudewater. The oracle reads each home twice: its days, then its whole 2027 calendar
      // for left-out bins, the last read. The first home's 2027 read fails once, so that home is judged again 2 s on.
      const fiber = yield* Effect.forkChild(sample(tenant, "0632", 3))
      yield* TestClock.adjust("3 seconds")
      const tally = yield* Fiber.join(fiber)
      assert.deepStrictEqual(
        { tried: tally.tried, flaky: tally.flaky.length, sameDaysAsPublished: tally.sameDaysAsPublished, differentDays: tally.differentDays, routedElsewhere: tally.routedElsewhere, leftOut: tally.leftOut },
        { tried: 3, flaky: 1, sameDaysAsPublished: 3, differentDays: [], routedElsewhere: 3, leftOut: 3 }
      )
    }).pipe(Effect.provide(layer([oudewater], [2]))))
})
