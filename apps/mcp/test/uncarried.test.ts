/**
 * A collection the collector's calendar does not carry in a municipality (`Coverage.uncarried`, paper collected by
 * local clubs, say), over HTTP through the real MijnAfvalwijzer SDK with a fixture entry (no registry entry declares
 * one yet). Every tool's answer for a home without such days carries the note in `partial_calendar`, an empty answer
 * included; a home whose calendar has such days gets none.
 */
import { assert, describe, it } from "@effect/vitest"
import { Calendar, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import { MijnAfvalwijzer, Registry, Testing, toCollector } from "@kliko/mijnafvalwijzer"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { TestClock } from "effect/testing"
import { connect, serve } from "./harness.ts"

const NOTE = "Local clubs collect paper in Testgemeente. Kliko does not know their days: check with the municipality."
const [first] = Registry.entries
const fixture: Registry.Entry = {
  ...first,
  id: "fixture",
  name: "Gemeente Testgemeente",
  served: [CoreTesting.testMunicipality],
  excluded: [],
  uncarried: [{ municipality: CoreTesting.testMunicipality, types: ["PAPER"], note: NOTE }]
}
// 0000ZZ 1 has no paper day; 0000ZZ 4 has paper every four weeks on Thursdays (7 January 2027 among them).
const site: Testing.FakeSite = {
  "/nl/0000ZZ/1/": { street: "Teststraat", town: "TESTDORP", entries: Arr.filter(Testing.defaultEntries, (e) => e.code !== "papier") },
  "/nl/0000ZZ/4/": { street: "Teststraat", town: "TESTDORP", entries: Testing.defaultEntries }
}
const calendar = Calendar.layer(Effect.map(Effect.service(MijnAfvalwijzer), (sdk) => [toCollector(fixture, sdk.forEntry(fixture), sdk.register)] as const)).pipe(
  Layer.provide(MijnAfvalwijzer.layerTest(site)),
  Layer.provide(ResponseCache.layerNone),
  Layer.provide(CoreTesting.layerLocator())
)

// Wednesday 6 January 2027, 19:00: nothing is collected tonight, tomorrow (but paper at 4) or on the 7th at 1.
const tools: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
  ["lookup_address", {}],
  ["get_upcoming_pickups", { days: 3 }],
  ["get_pickups_on_date", { date: "2027-01-07" }],
  ["get_next_pickup", {}],
  ["get_pickup_calendar", { months: 1 }],
  ["get_bins_to_put_out", {}]
]

const ask = (name: string, args: Record<string, unknown>, houseNumber: number) =>
  Effect.gen(function*() {
    yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2027-01-06T18:00:00Z")))
    const client = yield* connect(yield* serve({ calendar }))
    const tool = (yield* client.listTools()).find((t) => t.name === name)
    assert.isDefined(tool, name)
    const result = yield* client.callTool({ tool: tool!, arguments: { postcode: "0000ZZ", house_number: houseNumber, ...args } })
    assert.isNotTrue(result.isError, name)
    return result.structuredContent as Record<string, unknown> & { readonly partial_calendar?: string }
  })

describe("MCP: a collection the calendar does not carry", () => {
  for (const [name, args] of tools) {
    it.effect(`${name}: a home without paper days is told, also when nothing is coming up; one with paper days is not`, () =>
      Effect.gen(function*() {
        const without = yield* ask(name, args, 1)
        assert.include(without.partial_calendar ?? "", NOTE, name)
        const withPaper = yield* ask(name, args, 4)
        assert.notInclude(withPaper.partial_calendar ?? "", NOTE, name)
      }).pipe(Effect.scoped))
  }

  it.effect("the answers asked about an empty stretch are empty, and still carry the note", () =>
    Effect.gen(function*() {
      const upcoming = yield* ask("get_upcoming_pickups", { days: 3 }, 1)
      assert.deepStrictEqual(upcoming["pickups"], [])
      const bins = yield* ask("get_bins_to_put_out", {}, 1)
      assert.deepStrictEqual([bins["put_out_tonight"], bins["put_out_tomorrow"], bins["collected_today"]], [[], [], []])
      assert.include(bins.partial_calendar ?? "", NOTE)
    }).pipe(Effect.scoped))
})
