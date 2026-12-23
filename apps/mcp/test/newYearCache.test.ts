/**
 * A schedule window cached on 31 December, read after midnight. Some collectors cut their answer by the
 * year they are asked in. Reinis, when no answer says where its calendar ends, shows days through 31
 * December of today's year only. Amsterdam reads a Weesp date list in this year or the next, and a list
 * that fits only this year ends every collection of the unit on 31 December. A window either gave at 23:30
 * on 31 December lacks January's days that it gives at 00:30 on 1 January, so serving it then would say
 * "no pickups" for the coming weeks while `calendar_known_until` (asked further ahead, so read afresh)
 * says the calendar runs through 2027.
 */
import { assert, describe, it } from "@effect/vitest"
import { Amsterdam } from "@kliko/amsterdam"
import { Reinis, Testing as ReinisTesting } from "@kliko/reinis"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as KeyValueStore from "effect/persistence/KeyValueStore"
import { TestClock } from "effect/testing"
import { calendarWith, connect, OWNER_TOKEN, serve } from "./harness.ts"

const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))

/** GFT every Thursday (31 December 2026 is one), and no answer that says where Reinis's calendar ends. */
const silent = Reinis.layerTest({
  homes: {
    "0060ZZ:1:": {
      gemeente: "Voorne aan Zee",
      events: ReinisTesting.every("2026-10-01", 7, "2028-12-31").map((date) => ({ date, stream: "gft" }))
    }
  }
})

/**
 * A Weesp home: residual waste every Monday, paper on a date list whose days are Tuesdays in 2026 only
 * (in 2027 they fall on Wednesdays), as a list left from last year reads.
 */
const lastYearsList = Amsterdam.layerTest({
  "0009ZZ:1::": {
    street: "Teststraat",
    city: "Weesp",
    bagId: "0000000000000011",
    rules: [
      { fraction: "Rest", route: "ROLCONTAIN", interval: "1", frequency: "", days: "maandag", putOut: "Zondag vanaf 21.00 tot maandag 07.00 uur" },
      { fraction: "Papier", route: "ROLCONTAIN", interval: "4", frequency: "6-1 / 3-2 / 3-3 / 15-12 / 29-12", days: "dinsdag", putOut: "Maandag vanaf 21.00 tot dinsdag 07.00 uur" }
    ]
  }
})

const upcoming = (
  store: Layer.Layer<KeyValueStore.KeyValueStore>,
  address: Record<string, string> = { postcode: "0060ZZ", house_number: "1" },
  layers: Parameters<typeof calendarWith>[0] = { reinis: silent }
) =>
  Effect.gen(function*() {
    const client = yield* connect(yield* serve({ calendar: calendarWith({ ...layers, store }) }), { token: OWNER_TOKEN })
    const tool = (yield* client.listTools()).find((t) => t.name === "get_upcoming_pickups")
    assert.isDefined(tool)
    const result = yield* client.callTool({ tool: tool!, arguments: { ...address, days: 14 } })
    const content = result.structuredContent as {
      readonly pickups: ReadonlyArray<{ readonly date: string }>
      readonly calendar_known_until: string | null
    }
    return { dates: content.pickups.map((p) => p.date), knownUntil: content.calendar_known_until }
  })

describe("a schedule window cached before New Year", () => {
  it.effect("is read again after midnight, so January's days are shown", () =>
    Effect.gen(function*() {
      const store = Layer.succeedContext(yield* Layer.build(KeyValueStore.layerMemory))
      yield* at("2026-12-31T22:30:00Z") // 23:30 on 31 December in Amsterdam
      assert.deepStrictEqual(yield* upcoming(store), { dates: ["2026-12-31"], knownUntil: "2026-12-31" })
      yield* at("2026-12-31T23:30:00Z") // 00:30 on 1 January
      assert.deepStrictEqual(yield* upcoming(store), { dates: ["2027-01-07", "2027-01-14"], knownUntil: "2027-12-30" })
    }).pipe(Effect.scoped))

  it.effect("so a Weesp date list from last year no longer ends the other collections", () =>
    Effect.gen(function*() {
      const store = Layer.succeedContext(yield* Layer.build(KeyValueStore.layerMemory))
      const weesp = (s: Layer.Layer<KeyValueStore.KeyValueStore>) =>
        upcoming(s, { postcode: "0009ZZ", house_number: "1" }, { amsterdam: lastYearsList })
      yield* at("2026-12-31T22:30:00Z")
      assert.deepStrictEqual(yield* weesp(store), { dates: [], knownUntil: "2026-12-29" })
      yield* at("2026-12-31T23:30:00Z")
      assert.deepStrictEqual(yield* weesp(store), yield* weesp(KeyValueStore.layerMemory), "warm as cold")
      assert.deepStrictEqual((yield* weesp(store)).dates, ["2027-01-04", "2027-01-11"])
    }).pipe(Effect.scoped))

})
