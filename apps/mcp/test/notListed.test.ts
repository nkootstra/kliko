/**
 * A collector whose calendar lists some addresses only (`Coverage.unlisted`),
 * over the real MCP wire: a listed address carries the collector's note with
 * every answer, and a real address it does not list is told so, never "not
 * found" and never "no pickups".
 */
import { assert, describe, it } from "@effect/vitest"
import { Calendar, ResponseCache, Testing } from "@kliko/core"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { TestClock } from "effect/testing"
import { connect, serve } from "./harness.ts"

const NOTE = "Glass and textiles, and any type not listed, go to neighbourhood containers."
const REASON = "Testgemeente lists only homes with their own bins; neighbourhood containers have no fixed days."

const partialCalendar = Layer.unwrap(Effect.gen(function*() {
  const register = yield* Testing.makeRegister()
  const fake = yield* Testing.makeFake({
    register,
    coverage: {
      served: [Testing.testMunicipality],
      excluded: [],
      unlisted: [{ municipality: Testing.testMunicipality, listed: "homes with their own bins only", reason: REASON, note: NOTE }]
    }
  })
  return Calendar.layerOf(fake).pipe(Layer.provide(ResponseCache.layerNone), Layer.provide(Testing.layerLocator()))
}))

const call = (client: Effect.Success<ReturnType<typeof connect>>, name: string, args: Record<string, unknown>) =>
  Effect.gen(function*() {
    const tool = (yield* client.listTools()).find((t) => t.name === name)
    assert.isDefined(tool, name)
    return yield* client.callTool({ tool: tool!, arguments: args })
  })

describe("MCP server, a calendar that lists some addresses only", () => {
  it.effect("a listed address carries the note with every answer", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-10T12:00:00Z")))
      const client = yield* connect(yield* serve({ calendar: partialCalendar }))
      const address = { postcode: "0000ZZ", house_number: 1 }
      const tools = [
        "lookup_address",
        "get_upcoming_pickups",
        "get_pickups_on_date",
        "get_next_pickup",
        "get_pickup_calendar",
        "get_bins_to_put_out"
      ]
      const notes = yield* Effect.forEach(tools, (name) =>
        Effect.map(
          call(client, name, name === "get_pickups_on_date" ? { ...address, date: "2026-12-11" } : address),
          (result) => [name, result.isError ?? false, (result.structuredContent as { partial_calendar?: string }).partial_calendar]
        ))
      assert.deepStrictEqual(notes, tools.map((name) => [name, false, NOTE]))
    }).pipe(Effect.scoped))

  it.effect("a real address it does not list is told so, never not found and never without pickups", () =>
    Effect.gen(function*() {
      const client = yield* connect(yield* serve({ calendar: partialCalendar }))
      const result = yield* call(client, "get_next_pickup", { postcode: "0000ZZ", house_number: 3 })
      assert.isTrue(result.isError)
      const text = JSON.stringify(result.content)
      assert.include(text, "0000ZZ 3 is an address in Testgemeente, but Fake Collector's calendar does not list it.")
      assert.include(text, REASON)
      assert.notInclude(text, "No address found")
      assert.include(text, "https://github.com/nkootstra/kliko/issues")
      const missing = yield* call(client, "lookup_address", { postcode: "0000ZZ", house_number: 9 })
      assert.include(JSON.stringify(missing.content), "No address found for 0000ZZ 9")
    }).pipe(Effect.scoped))
})
