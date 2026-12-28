/**
 * What each pickup tool answers at the kinds of home Leiden's admission run of 27 December 2026 met: one with its own
 * bins, one with only its Christmas-tree day (most homes), and one with nothing listed (none that day, but every
 * tree-only home once its tree day has passed). Over MCP, through the real server and Leiden's own registry entry,
 * with the in-memory BurgerPortaal.
 */
import { assert, describe, it } from "@effect/vitest"
import { Burgerportaal, Registry } from "@kliko/burgerportaal"
import { Municipality, Testing } from "@kliko/core"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import { TestClock } from "effect/testing"
import { calendarWith, connect, OWNER_TOKEN, register, serve } from "./harness.ts"

const leiden = Registry.entries.find((e) => e.id === "gemeente-leiden")

const home = (houseNumber: number, days: ReadonlyArray<readonly [string, string]>) => ({
  postCode: "0000ZZ",
  houseNumber,
  addition: "",
  municipalityId: "0546",
  pickups: days.map(([date, fraction]) => ({ date, fraction }))
})

const TREE_DAY = ["2027-01-09", "KERSTBOOM"] as const
const homes = {
  [leiden?.organisationId ?? "none"]: [
    home(1, [["2026-12-28", "REST"], ["2026-12-30", "GFT"], ["2027-01-05", "PAPIER"], TREE_DAY, ["2027-01-11", "REST"]]),
    home(2, [TREE_DAY]),
    home(3, [])
  ]
}

const stack = calendarWith({
  burgerportaal: Burgerportaal.layerTest(homes),
  locator: Testing.layerLocator({ ...register, "0000ZZ": [Municipality.make("0546", "Leiden")] })
})

const TOOLS: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
  ["get_bins_to_put_out", {}],
  ["get_next_pickup", {}],
  ["get_upcoming_pickups", { days: 30 }],
  ["get_pickups_on_date", { date: "2026-12-28" }],
  ["get_pickup_calendar", { months: 1 }]
]

const ask = Effect.gen(function*() {
  yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-27T18:00:00Z")))
  const client = yield* connect(yield* serve({ calendar: stack }), { token: OWNER_TOKEN })
  const tools = yield* client.listTools()
  return (houseNumber: number, name: string, args: Record<string, unknown>) =>
    client.callTool({ tool: tools.find((t) => t.name === name)!, arguments: { postcode: "0000ZZ", house_number: houseNumber, ...args } })
})

const reasons = (answer: unknown) =>
  (((answer as Record<string, unknown>)["unresolved_schedules"] ?? []) as ReadonlyArray<{ readonly reason: string }>).map((u) => u.reason)
const days = (list: unknown) => (list as ReadonlyArray<{ readonly date: string; readonly type: string }>).map((p) => `${p.date} ${p.type}`)

describe("Leiden's homes, in every pickup tool", () => {
  it.effect("a home with its own bins gets its days under Kliko's types, and no warning", () =>
    Effect.gen(function*() {
      const call = yield* ask
      const answers: Record<string, any> = {}
      for (const [name, args] of TOOLS) {
        const result = yield* call(1, name, args)
        assert.isNotTrue(result.isError, name)
        assert.deepStrictEqual(reasons(result.structuredContent), [], name)
        answers[name] = result.structuredContent
      }
      const all = ["2026-12-28 GREY_PACKAGES", "2026-12-30 GREEN", "2027-01-05 PAPER", "2027-01-09 TREE", "2027-01-11 GREY_PACKAGES"]
      assert.deepStrictEqual(days(answers["get_upcoming_pickups"].pickups), all)
      assert.deepStrictEqual(days(answers["get_pickup_calendar"].months.flatMap((m: { pickups: unknown }) => m.pickups)), all)
      assert.deepStrictEqual(days([answers["get_next_pickup"].next]), all.slice(0, 1))
      assert.deepStrictEqual(days(answers["get_pickups_on_date"].pickups), all.slice(0, 1))
      // Leiden's rule is the day itself, before 7.00: tomorrow, never tonight.
      assert.deepStrictEqual(days(answers["get_bins_to_put_out"].put_out_tonight), [])
      assert.deepStrictEqual(days(answers["get_bins_to_put_out"].put_out_tomorrow), all.slice(0, 1))
    }).pipe(Effect.scoped))

  it.effect("a home with only its tree day: every tool says Kliko can confirm no bin day", () =>
    Effect.gen(function*() {
      const call = yield* ask
      for (const [name, args] of TOOLS) {
        const result = yield* call(2, name, args)
        assert.isNotTrue(result.isError, name)
        assert.deepStrictEqual(reasons(result.structuredContent), ["no_bin_day_confirmed"], name)
      }
    }).pipe(Effect.scoped))

  it.effect("a home with nothing listed: every tool says Kliko cannot answer, never 'no pickups'", () =>
    Effect.gen(function*() {
      const call = yield* ask
      for (const [name, args] of TOOLS) {
        const result = yield* call(3, name, args)
        assert.isTrue(result.isError, name)
        assert.include(JSON.stringify(result.content), "cannot read", name)
      }
    }).pipe(Effect.scoped))
})
