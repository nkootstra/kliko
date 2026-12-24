/**
 * A calendar that has run out: the collector's last published day has passed
 * and next year is not published. The tools must say how far the calendar was
 * known (a day before today), never `calendar_known_until: null`, which tells
 * the model the address has no kerbside pickups at all. Checked on both sides
 * of midnight on 31 December, with the cache warm and cold.
 *
 * The look-back finds last year's days only where the upstream still lists
 * them after 1 January: Opzet (a year per request), Rd4, ROVA, Ximmio and
 * Circulus do; MijnAfvalwijzer's page and DeAfvalApp's data service hold the
 * current calendar year only, so they are not used here.
 */
import { assert, describe, it } from "@effect/vitest"
import { Opzet, Testing as OpzetTesting } from "@kliko/opzet"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as KeyValueStore from "effect/persistence/KeyValueStore"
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
 * HVC on Opzet, which answers a calendar year it has not published with `[]` and keeps listing last
 * year (`kalender/2026`) after 1 January, as the live hosts do: `0004ZZ 1` has its 2026 days only,
 * the last on 22 December, and `0004ZZ 2A` is a flat with shared containers, listed with no days.
 */
const ranOut = Opzet.layerTest(
  {
    ...opzetData,
    calendar: {
      "0000010000000001": OpzetTesting.defaultCalendar.filter((entry) => entry.date <= "2026-12-22"),
      "0000010000000002": []
    }
  },
  prezeroData,
  darData,
  middelburgVlissingenData,
  middelburgData,
  bestData
)

const home = { postcode: "0004ZZ", house_number: "1" }
const flat = { postcode: "0004ZZ", house_number: "2", house_letter: "A" }

/** The three questions a resident asks, as the model sees them: the next pickup, the coming days and one day. */
const ask = (client: Effect.Success<ReturnType<typeof connect>>, address: Record<string, string | null>, date = "2027-01-05") =>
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
  Effect.flatMap(serve({ calendar: calendarWith({ opzet: ranOut, store }) }), (fetch) => connect(fetch, { token: OWNER_TOKEN }))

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

  it.effect("the bins to put out on New Year's Eve say how far it is known, so nothing tonight is not read as no pickup tomorrow", () =>
    Effect.gen(function*() {
      yield* at("2026-12-31T19:00:00Z") // 20:00 on 31 December in Amsterdam
      const bins = (address: Record<string, string>) =>
        Effect.map(call(client, "get_bins_to_put_out", address), (answer) => answer as typeof answer & { readonly put_out_tonight: ReadonlyArray<unknown> })
      const client = yield* clientOver(KeyValueStore.layerMemory)
      const ranOutHome = yield* bins(home)
      assert.deepStrictEqual(ranOutHome.put_out_tonight, [])
      // 1 January is after the last known day: not published, never "no pickup".
      assert.strictEqual(ranOutHome.calendar_known_until, "2026-12-22")
      assert.isNull((yield* bins(flat)).calendar_known_until)
      // A full calendar with nothing on 1 January answers the same bins, and tells them apart by this field only.
      const full = yield* bins({ postcode: "0010ZZ", house_number: "1" })
      assert.deepStrictEqual(full.put_out_tonight, [])
      assert.strictEqual(full.calendar_known_until, "2027-12-20")
      // The model is told so, by the tool and by the bins_tonight prompt.
      const tool = (yield* client.listTools()).find((t) => t.name === "get_bins_to_put_out")
      assert.include(tool?.description ?? "", "after calendar_known_until")
      const prompt = (yield* client.listPrompts()).find((p) => p.name === "bins_tonight")
      assert.isDefined(prompt)
      const said = JSON.stringify((yield* client.getPrompt({ prompt: prompt! })).messages)
      assert.include(said, "if calendar_known_until is before tomorrow, tomorrow's collections are not published yet")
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
