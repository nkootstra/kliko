/**
 * Collectors that start or move a calendar at New Year, asked either side of midnight in Amsterdam with a
 * cache warmed in December: the answer is the same as with an empty cache, so a window or an address
 * stored before the switch never decides who answers after it. Middelburg moves its calendar on 1 January
 * (the same collector), Best's own host starts on 1 January, BAT starts in Oisterwijk on 4 January.
 */
import { assert, describe, it } from "@effect/vitest"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as KeyValueStore from "effect/persistence/KeyValueStore"
import { TestClock } from "effect/testing"
import { calendarWith, connect, OWNER_TOKEN, serve } from "./harness.ts"

const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))

/** What a resident sees for the coming two weeks, and who collects, over the given store. */
const seen = (store: Layer.Layer<KeyValueStore.KeyValueStore>, address: Record<string, unknown>) =>
  Effect.gen(function*() {
    const client = yield* connect(yield* serve({ calendar: calendarWith({ store }) }), { token: OWNER_TOKEN })
    const tools = yield* client.listTools()
    const call = (name: string, args: Record<string, unknown>) =>
      Effect.map(client.callTool({ tool: tools.find((t) => t.name === name)!, arguments: args }), (r) => ({
        error: r.isError ?? false,
        content: r.structuredContent as Record<string, unknown> | undefined
      }))
    const upcoming = yield* call("get_upcoming_pickups", { ...address, days: 14 })
    const lookup = yield* call("lookup_address", address)
    return {
      error: upcoming.error,
      pickups: (upcoming.content?.["pickups"] as ReadonlyArray<{ readonly date: string }> | undefined)?.map((p) => p.date),
      notCovered: upcoming.content?.["not_covered"],
      knownUntil: upcoming.content?.["calendar_known_until"],
      collector: (lookup.content?.["address"] as { readonly collector?: string | null } | undefined)?.collector
    }
  })

describe("a collector that starts at New Year, with a cache warmed in December", () => {
  it.effect.each([
    ["Middelburg moves its calendar on 1 January", { postcode: "0016ZZ", house_number: 1 }, "2026-12-31"],
    ["Best's own host starts on 1 January", { postcode: "0017ZZ", house_number: 1 }, "2026-12-31"],
    ["BAT starts in Oisterwijk on 4 January", { postcode: "0181ZZ", house_number: 1 }, "2027-01-03"]
  ] as const)("%s: either side of midnight, warm answers as cold", ([, address, eve]) =>
    Effect.gen(function*() {
      const store = Layer.succeedContext(yield* Layer.build(KeyValueStore.layerMemory))
      yield* at("2026-12-30T10:00:00Z")
      yield* seen(store, address)
      for (const time of [`${eve}T22:59:00Z`, `${eve}T23:01:00Z`]) {
        yield* at(time)
        const warm = yield* seen(store, address)
        assert.deepStrictEqual(warm, yield* seen(KeyValueStore.layerMemory, address), time)
      }
    }).pipe(Effect.scoped))

  it.effect("the collector named changes exactly at midnight in Amsterdam", () =>
    Effect.gen(function*() {
      const store = Layer.succeedContext(yield* Layer.build(KeyValueStore.layerMemory))
      const middelburg = { postcode: "0016ZZ", house_number: 1 }
      yield* at("2026-12-30T10:00:00Z")
      yield* seen(store, middelburg)
      yield* at("2026-12-31T22:59:00Z")
      assert.strictEqual((yield* seen(store, middelburg)).collector, "Gemeenten Middelburg en Vlissingen")
      yield* at("2026-12-31T23:01:00Z")
      assert.strictEqual((yield* seen(store, middelburg)).collector, "Gemeente Middelburg")
    }).pipe(Effect.scoped))
})
