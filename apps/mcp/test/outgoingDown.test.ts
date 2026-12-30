/**
 * Middelburg on 31 December 2026: the shared Middelburg and Vlissingen host collects through today and Middelburg's
 * own host from tomorrow. The shared host's calendar is down (its address lookup still answers), with the cache cold.
 * A question wholly on the next collector's days is answered from it, and the outage is logged. A question that holds
 * today, the shared host's own day, fails as any outage does: never "no pickups". Uses the fake postcode 0016ZZ.
 */
import { assert, describe, it } from "@effect/vitest"
import { Opzet, Retry as OpzetRetry, Testing as OpzetTesting } from "@kliko/opzet"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as References from "effect/References"
import { TestClock } from "effect/testing"
import {
  bestData,
  calendarWith,
  connect,
  darData,
  middelburgData,
  middelburgVlissingenData,
  opzetData,
  OWNER_TOKEN,
  prezeroData,
  serve
} from "./harness.ts"

const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))
const home = { postcode: "0016ZZ", house_number: 1 }

/** The shared host's streams and calendar fail with `body` (its address lookup answers); every other host answers. */
const sharedDown = (status: number, body: string, contentType: string) =>
  Opzet.layerWith({}).pipe(
    Layer.provide(Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request, url) =>
        url.origin === middelburgVlissingenData.host && url.pathname.startsWith("/rest/")
          ? Effect.succeed(HttpClientResponse.fromWeb(request, new Response(body, { status, headers: { "content-type": contentType } })))
          : OpzetTesting.respond([opzetData, prezeroData, darData, middelburgVlissingenData, middelburgData, bestData])(request, url))
    )),
    Layer.provide(OpzetRetry.layer(OpzetRetry.noRetries))
  )

const outages = [
  ["a short outage", sharedDown(503, "unavailable", "text/plain"), true],
  ["a lasting failure", sharedDown(200, "{not json", "application/json"), false]
] as const

interface Result {
  readonly isError: boolean
  readonly content: Record<string, unknown> | undefined
}

/** Each question over one cold server, with the warnings it logged. */
const askAll = (opzet: Layer.Layer<Opzet>, questions: ReadonlyArray<readonly [string, Record<string, unknown>]>) =>
  Effect.gen(function*() {
    const logs: Array<string> = []
    const capture = Logger.make((options) => logs.push(
      JSON.stringify([options.logLevel, options.message, options.fiber.getRef(References.CurrentLogAnnotations)])
    ))
    const results = yield* Effect.gen(function*() {
      const client = yield* connect(yield* serve({ calendar: calendarWith({ opzet }) }), { token: OWNER_TOKEN })
      const tools = yield* client.listTools()
      return yield* Effect.forEach(questions, ([name, args]) =>
        Effect.map(
          client.callTool({ tool: tools.find((t) => t.name === name)!, arguments: { ...home, ...args } }),
          (r): Result => ({ isError: r.isError ?? false, content: r.structuredContent as Record<string, unknown> | undefined })
        ))
    }).pipe(Effect.provide(Logger.layer([capture])))
    return { results, logs }
  })

const dates = (result: Result | undefined) =>
  (result?.content?.["pickups"] as ReadonlyArray<{ readonly date: string }> | undefined)?.map((p) => p.date)

describe("Middelburg's outgoing host is down on 31 December, with the cache cold", () => {
  it.effect.each(outages)("%s: a question on Middelburg's own host's days is answered from it", ([, opzet, transient]) =>
    Effect.gen(function*() {
      yield* at("2026-12-31T10:00:00Z")
      const { logs, results: [friday, wednesday, firstDay] } = yield* askAll(opzet, [
        // Middelburg's own host lists Fridays; the shared host lists Wednesdays, and never shows a day after today.
        ["get_pickups_on_date", { date: "2027-01-08" }],
        ["get_pickups_on_date", { date: "2027-01-06" }],
        ["get_pickups_on_date", { date: "2027-01-01" }]
      ])
      assert.deepStrictEqual(friday?.isError, false, JSON.stringify(friday?.content))
      assert.deepStrictEqual(dates(friday), ["2027-01-08"])
      assert.deepStrictEqual(dates(wednesday), [])
      assert.deepStrictEqual(dates(firstDay), ["2027-01-01"])
      for (const result of [friday, wednesday, firstDay]) {
        // Known as far as the next host publishes: never null, which reads as "no kerbside pickups".
        assert.strictEqual(result?.content?.["calendar_known_until"], "2027-12-31")
        assert.isUndefined(result?.content?.["unavailable"])
        assert.isUndefined(result?.content?.["unresolved_schedules"])
      }
      // The outgoing host's outage is logged, never hidden, and without the address.
      const warnings = logs.filter((line) => line.includes("collector unavailable"))
      assert.isNotEmpty(warnings)
      for (const line of warnings) assert.include(line, `"transient":${transient}`)
      assert.notInclude(logs.join(), "0016ZZ")
    }).pipe(Effect.scoped))

  it.effect.each(outages)("%s: a question that holds today, the outgoing host's own day, fails as an outage", ([, opzet]) =>
    Effect.gen(function*() {
      yield* at("2026-12-31T10:00:00Z")
      const { results } = yield* askAll(opzet, [
        ["get_upcoming_pickups", { days: 14 }],
        ["get_pickups_on_date", { date: "2026-12-31" }],
        ["get_next_pickup", {}],
        ["get_bins_to_put_out", {}]
      ])
      for (const result of results) assert.isTrue(result.isError)
    }).pipe(Effect.scoped))

  it.effect.each(outages)("%s: from midnight on 1 January the outgoing host is not asked", ([, opzet]) =>
    Effect.gen(function*() {
      yield* at("2026-12-31T23:01:00Z")
      const { results: [upcoming, friday] } = yield* askAll(opzet, [
        ["get_upcoming_pickups", { days: 14 }],
        ["get_pickups_on_date", { date: "2027-01-08" }]
      ])
      assert.deepStrictEqual(dates(upcoming), ["2027-01-01", "2027-01-08", "2027-01-15"])
      assert.deepStrictEqual(dates(friday), ["2027-01-08"])
      assert.strictEqual(friday?.content?.["calendar_known_until"], "2027-12-31")
    }).pipe(Effect.scoped))
})
