/**
 * What "which bin goes out tonight?" answers at a Leiden home whose only listed day is its Christmas-tree day, as on
 * 27 December 2026 when BurgerPortaal lists from today and 2027's bins may not be published yet. Over MCP, through the
 * real server, with the in-memory BurgerPortaal. Pinned so the wording the owner judges is the wording served: Leiden
 * declares `treeDayOnly`, so each answer carries `no_bin_day_confirmed` (the owner's decision of 25 December 2026).
 */
import { assert, describe, it } from "@effect/vitest"
import { Burgerportaal, Registry } from "@kliko/burgerportaal"
import { Municipality, Testing } from "@kliko/core"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import { TestClock } from "effect/testing"
import { calendarWith, connect, OWNER_TOKEN, register, serve } from "./harness.ts"

const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))

const leiden = Registry.entries.find((e) => e.id === "gemeente-leiden")

/** A Leiden home with one Christmas-tree day and no bin day. */
const homes = {
  [leiden?.organisationId ?? "none"]: [
    { postCode: "0000ZZ", houseNumber: 1, addition: "", municipalityId: "0546", pickups: [{ date: "2027-01-09", fraction: "KERSTBOOM" }] }
  ]
}

const stack = calendarWith({
  burgerportaal: Burgerportaal.layerTest(homes),
  locator: Testing.layerLocator({ ...register, "0000ZZ": [Municipality.make("0546", "Leiden")] })
})

const binsTonight = (client: Effect.Success<ReturnType<typeof connect>>) =>
  Effect.gen(function*() {
    const tools = yield* client.listTools()
    const tool = tools.find((t) => t.name === "get_bins_to_put_out")
    assert.isDefined(tool)
    const result = yield* client.callTool({ tool: tool!, arguments: { postcode: "0000ZZ", house_number: "1" } })
    assert.isNotTrue(result.isError)
    return result.structuredContent as Record<string, unknown>
  })

const kinds = (list: unknown) => (list as ReadonlyArray<{ readonly type: string }>).map((p) => p.type)

/** The undated schedules' reasons: Leiden's home has one, `no_bin_day_confirmed`, never "nothing goes out". */
const reasons = (answer: Record<string, unknown>) =>
  ((answer["unresolved_schedules"] ?? []) as ReadonlyArray<{ readonly reason: string }>).map((u) => u.reason)

describe("a Leiden home with only its Christmas-tree day", () => {
  it.effect("on 27 December: nothing tonight or tomorrow, and Kliko says it can confirm no bin day", () =>
    Effect.gen(function*() {
      yield* at("2026-12-27T18:00:00Z")
      const client = yield* connect(yield* serve({ calendar: stack }), { token: OWNER_TOKEN })
      const answer = yield* binsTonight(client)
      assert.deepStrictEqual(answer["put_out_tonight"], [])
      assert.deepStrictEqual(answer["put_out_tomorrow"], [])
      assert.deepStrictEqual(answer["collected_today"], [])
      assert.deepStrictEqual(answer["check_with_collector"], [])
      assert.strictEqual(answer["calendar_known_until"], "2027-01-09")
      // The tree day is after tomorrow, so only this schedule tells the model not to conclude "nothing".
      assert.deepStrictEqual(reasons(answer), ["no_bin_day_confirmed"])
    }).pipe(Effect.scoped))

  it.effect("on 8 January: the tree goes out tomorrow morning, under Leiden's own rule, not tonight", () =>
    Effect.gen(function*() {
      yield* at("2027-01-08T18:00:00Z")
      const client = yield* connect(yield* serve({ calendar: stack }), { token: OWNER_TOKEN })
      const answer = yield* binsTonight(client)
      assert.deepStrictEqual(answer["put_out_tonight"], [])
      assert.deepStrictEqual(kinds(answer["put_out_tomorrow"]), ["TREE"])
      const [tree] = answer["put_out_tomorrow"] as ReadonlyArray<Record<string, unknown>>
      assert.strictEqual(tree?.["date"], "2027-01-09")
      assert.strictEqual(tree?.["put_out"], leiden?.putOut.byMunicipality["0546"]?.["KERSTBOOM"]?.instruction)
      assert.deepStrictEqual(reasons(answer), ["no_bin_day_confirmed"])
    }).pipe(Effect.scoped))

  it.effect("on 10 January, after the tree day: nothing ahead, and Kliko still says it can confirm no bin day", () =>
    Effect.gen(function*() {
      yield* at("2027-01-10T18:00:00Z")
      const client = yield* connect(yield* serve({ calendar: stack }), { token: OWNER_TOKEN })
      const answer = yield* binsTonight(client)
      assert.deepStrictEqual(answer["put_out_tonight"], [])
      assert.deepStrictEqual(answer["put_out_tomorrow"], [])
      // The fake still lists the 9th, as a calendar cached before it would; days before today are not counted. The
      // live portal would list nothing, which Leiden's `Unproven` answers as the collector's "no days" error.
      assert.strictEqual(answer["calendar_known_until"], "2027-01-09")
      assert.deepStrictEqual(reasons(answer), ["no_bin_day_confirmed"])
    }).pipe(Effect.scoped))
})
