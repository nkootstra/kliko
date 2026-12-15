/**
 * A calendar that has run out: the collector's last published day has passed
 * and next year is not published. The tools must say how far the calendar was
 * known (a day before today), never `calendar_known_until: null`, which tells
 * the model the address has no kerbside pickups at all. Checked on both sides
 * of midnight on 31 December, with the cache warm and cold.
 */
import { assert, describe, it } from "@effect/vitest"
import { Testing } from "@kliko/core"
import { DeAfvalApp } from "@kliko/deafvalapp"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as KeyValueStore from "effect/persistence/KeyValueStore"
import { TestClock } from "effect/testing"
import { calendarWith, connect, OWNER_TOKEN, serve } from "./harness.ts"

const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))

const call = (client: Effect.Success<ReturnType<typeof connect>>, name: string, args: Record<string, unknown>) =>
  Effect.gen(function*() {
    const tools = yield* client.listTools()
    const tool = tools.find((t) => t.name === name)
    assert.isDefined(tool, name)
    return (yield* client.callTool({ tool: tool!, arguments: args })).structuredContent as {
      readonly next?: unknown
      readonly pickups?: ReadonlyArray<unknown>
      readonly calendar_known_until: string | null
    }
  })

/**
 * Land van Cuijk on DeAfvalApp: `0013ZZ 1` has 2026 only, its last day 22 December (next year not
 * published), and `0013ZZ 2` is a flat with shared containers, listed with no days at all.
 */
const ranOut = DeAfvalApp.layerTest({
  schedules: {
    "0013ZZ:1:": [
      { code: "ZAK_BLAUW", date: "2026-12-01" },
      { code: "GFT", date: "2026-12-08" },
      { code: "PBP", date: "2026-12-15" },
      { code: "PAPIER", date: "2026-12-22" }
    ]
  },
  register: { "0013ZZ": Testing.testAddresses }
})

const home = { postcode: "0013ZZ", house_number: "1" }
const flat = { postcode: "0013ZZ", house_number: "2" }

/** The three questions a resident asks, as the model sees them: the next pickup, the coming days and one day. */
const ask = (client: Effect.Success<ReturnType<typeof connect>>, address: Record<string, string>, date = "2027-01-05") =>
  Effect.gen(function*() {
    const next = yield* call(client, "get_next_pickup", address)
    const upcoming = yield* call(client, "get_upcoming_pickups", { ...address, days: 14 })
    const onDay = yield* call(client, "get_pickups_on_date", { ...address, date })
    assert.isNull(next.next ?? null)
    assert.deepStrictEqual(upcoming.pickups, [])
    assert.deepStrictEqual(onDay.pickups, [])
    return [next.calendar_known_until, upcoming.calendar_known_until, onDay.calendar_known_until]
  })

const clientOver = (store: Layer.Layer<KeyValueStore.KeyValueStore>) =>
  Effect.flatMap(serve({ calendar: calendarWith({ deafvalapp: ranOut, store }) }), (fetch) => connect(fetch, { token: OWNER_TOKEN }))

describe("a calendar that has run out", () => {
  it.effect.each([
    ["23:59 on 31 December", "2026-12-31T22:59:00Z"],
    ["00:00:01 on 1 January", "2026-12-31T23:00:01Z"],
    ["4 January", "2027-01-04T08:00:00Z"]
  ] as const)("is known until its last day, not read as no pickups, at %s", ([, iso]) =>
    Effect.gen(function*() {
      yield* at(iso)
      const client = yield* clientOver(KeyValueStore.layerMemory)
      assert.deepStrictEqual(yield* ask(client, home), ["2026-12-22", "2026-12-22", "2026-12-22"])
      // A flat with no kerbside pickups still reads as one.
      assert.deepStrictEqual(yield* ask(client, flat), [null, null, null])
    }).pipe(Effect.scoped))

  it.effect("the cache written at 23:59 answers the same after midnight", () =>
    Effect.gen(function*() {
      const store = Layer.succeedContext(yield* Layer.build(KeyValueStore.layerMemory))
      yield* at("2026-12-31T22:59:00Z")
      assert.deepStrictEqual(yield* ask(yield* clientOver(store), home), ["2026-12-22", "2026-12-22", "2026-12-22"])
      yield* at("2026-12-31T23:00:01Z")
      assert.deepStrictEqual(yield* ask(yield* clientOver(store), home), ["2026-12-22", "2026-12-22", "2026-12-22"])
    }).pipe(Effect.scoped))

  it.effect("looks back about two months, no further", () =>
    Effect.gen(function*() {
      // 62 days after 22 December is 22 February.
      yield* at("2027-02-22T10:00:00Z")
      assert.deepStrictEqual(yield* ask(yield* clientOver(KeyValueStore.layerMemory), home, "2027-03-01"), ["2026-12-22", "2026-12-22", "2026-12-22"])
      yield* at("2027-02-23T10:00:00Z")
      assert.deepStrictEqual(yield* ask(yield* clientOver(KeyValueStore.layerMemory), home, "2027-03-01"), [null, null, null])
    }).pipe(Effect.scoped))

  it.effect("an Rd4 home after its last 2027 day, with 2028 not published", () =>
    Effect.gen(function*() {
      // Rd4's fixture lists 2026 and 2027; its last 2027 day is 20 December.
      yield* at("2027-12-22T10:00:00Z")
      const client = yield* clientOver(KeyValueStore.layerMemory)
      assert.deepStrictEqual(yield* ask(client, { postcode: "0010ZZ", house_number: "1" }, "2028-01-10"), ["2027-12-20", "2027-12-20", "2027-12-20"])
    }).pipe(Effect.scoped))
})
