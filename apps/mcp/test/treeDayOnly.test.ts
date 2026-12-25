/**
 * A home whose collector's calendar lists nothing ahead but its Christmas-tree day (`Coverage.treeDayOnly`, declared
 * by Leiden's BurgerPortaal entry once admitted), over HTTP through the real BurgerPortaal SDK with a fixture entry,
 * not Leiden's. Every pickup tool's answer at a home with no regular bin day ahead carries one `no_bin_day_confirmed` schedule, so the model never says nothing goes
 * out. Decided over the home's calendar from today to a year ahead: a bin day after the asked days keeps it away, and
 * a home whose tree day has passed, or that lists nothing at all, keeps it. An entry that does not declare it for the
 * home's municipality answers exactly as before.
 */
import { assert, describe, it } from "@effect/vitest"
import { Burgerportaal, Registry, toCollector } from "@kliko/burgerportaal"
import { Calendar, Municipality, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { TestClock } from "effect/testing"
import { connect, serve } from "./harness.ts"

const TESTGEMEENTE = Municipality.make("9001", "Testgemeente")
const ANDERDORP = Municipality.make("9002", "Anderdorp")
const ORGANISATION = "900100000000000001"

const [{ codesFrom: _codesFrom, ...first }] = Registry.entries
/** A BurgerPortaal organisation with Leiden's kind of codes, serving Testgemeente and Anderdorp. */
const fixture = (treeDayOnly?: ReadonlyArray<Municipality.Municipality>, emptyCalendar: Registry.Entry["emptyCalendar"] = "NoKerbside"): Registry.Entry => ({
  ...first,
  organisationId: ORGANISATION,
  served: [TESTGEMEENTE, ANDERDORP],
  excluded: [],
  starts: [],
  codes: { REST: "GREY", GFT: "GREEN", PAPIER: "PAPER", KERSTBOOM: "TREE", KCA: "MOBILE_DROP_OFF" },
  putOut: { everywhere: {}, byMunicipality: {} },
  emptyCalendar,
  ...(treeDayOnly === undefined ? {} : { treeDayOnly: treeDayOnly.map((municipality) => ({ municipality })) })
})

const unit = (houseNumber: number, pickups: ReadonlyArray<{ readonly date: string; readonly fraction: string }>) => ({
  postCode: "0000ZZ",
  houseNumber,
  addition: "",
  municipalityId: TESTGEMEENTE.code,
  pickups
})

/**
 * As the portal lists them on 27 December 2026, from today: 1 only its tree day; 2 its tree day and a residual-waste
 * day in February, after every asked range below; 3 nothing at all (its tree day passed, or none); 4 the tree day
 * and a residual-waste day the next morning; 5 the tree day and a code Kliko does not know; 6 the tree day and a
 * chemokar (a drop-off); 7 the tree day today.
 */
const homes = {
  [ORGANISATION]: [
    unit(1, [{ date: "2027-01-09", fraction: "KERSTBOOM" }]),
    unit(2, [{ date: "2027-01-09", fraction: "KERSTBOOM" }, { date: "2027-02-15", fraction: "REST" }]),
    unit(3, []),
    unit(4, [{ date: "2026-12-28", fraction: "REST" }, { date: "2027-01-09", fraction: "KERSTBOOM" }]),
    unit(5, [{ date: "2026-12-29", fraction: "ONBEKEND" }, { date: "2027-01-09", fraction: "KERSTBOOM" }]),
    unit(6, [{ date: "2026-12-29", fraction: "KCA" }, { date: "2027-01-09", fraction: "KERSTBOOM" }]),
    unit(7, [{ date: "2026-12-27", fraction: "KERSTBOOM" }])
  ]
}

const stackFor = (entry: Registry.Entry) =>
  Calendar.layer(Effect.map(Effect.service(Burgerportaal), (api) => [toCollector(entry, api)] as const)).pipe(
    Layer.provide(Burgerportaal.layerTest(homes)),
    Layer.provide(ResponseCache.layerNone),
    Layer.provide(CoreTesting.layerLocator({ "0000ZZ": [TESTGEMEENTE] }))
  )

/** Declares the warning for the home's municipality. */
const declared = stackFor(fixture([TESTGEMEENTE]))
/** Declares it for another municipality only: the home's answers must be as without it. */
const elsewhere = stackFor(fixture([ANDERDORP]))
/** Declares nothing: the answers Kliko gave before. */
const undeclared = stackFor(fixture())
/** Declares it, with Leiden's rule for a home that lists nothing: `Unproven`. */
const unproven = stackFor(fixture([TESTGEMEENTE], "Unproven"))

const PICKUP_TOOLS: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
  ["get_bins_to_put_out", {}],
  ["get_next_pickup", {}],
  ["get_pickups_on_date", { date: "2026-12-29" }],
  ["get_upcoming_pickups", { days: 7 }],
  ["get_pickup_calendar", { months: 1 }]
]

const ask = (calendar: Layer.Layer<Calendar.Calendar>, iso: string, name: string, args: Record<string, unknown>, houseNumber: number) =>
  Effect.gen(function*() {
    yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))
    const client = yield* connect(yield* serve({ calendar }))
    const tool = (yield* client.listTools()).find((t) => t.name === name)
    assert.isDefined(tool, name)
    const result = yield* client.callTool({ tool: tool!, arguments: { postcode: "0000ZZ", house_number: houseNumber, ...args } })
    assert.isNotTrue(result.isError, name)
    return result.structuredContent as Record<string, unknown>
  }).pipe(Effect.scoped)

/** The answer as served, an error answer included. */
const askAny = (calendar: Layer.Layer<Calendar.Calendar>, iso: string, name: string, args: Record<string, unknown>, houseNumber: number) =>
  Effect.gen(function*() {
    yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))
    const client = yield* connect(yield* serve({ calendar }))
    const tool = (yield* client.listTools()).find((t) => t.name === name)
    assert.isDefined(tool, name)
    const result = yield* client.callTool({ tool: tool!, arguments: { postcode: "0000ZZ", house_number: houseNumber, ...args } })
    return { isError: result.isError === true, structured: result.structuredContent ?? null, content: result.content }
  }).pipe(Effect.scoped)

const reasons = (answer: Record<string, unknown>) =>
  ((answer["unresolved_schedules"] ?? []) as ReadonlyArray<{ readonly reason: string }>).map((u) => u.reason)

const DECEMBER = "2026-12-27T18:00:00Z"

describe("MCP: a home whose calendar lists only its Christmas-tree day", () => {
  for (const [name, args] of PICKUP_TOOLS) {
    it.effect(`${name}: warns at a tree-only home and at one with nothing listed, never at one with a bin day ahead`, () =>
      Effect.gen(function*() {
        assert.deepStrictEqual(reasons(yield* ask(declared, DECEMBER, name, args, 1)), ["no_bin_day_confirmed"], `${name}: tree only`)
        assert.deepStrictEqual(reasons(yield* ask(declared, DECEMBER, name, args, 3)), ["no_bin_day_confirmed"], `${name}: nothing listed`)
        // Its bin day is in February, outside every asked range here: the known calendar decides, not the question.
        assert.deepStrictEqual(reasons(yield* ask(declared, DECEMBER, name, args, 2)), [], `${name}: a bin day after the asked days`)
        assert.deepStrictEqual(reasons(yield* ask(declared, DECEMBER, name, args, 4)), [], `${name}: a bin day tomorrow`)
        // Another dated type that is no bin for Kliko keeps it: an unknown code (which may be a bin), or a drop-off.
        assert.deepStrictEqual(reasons(yield* ask(declared, DECEMBER, name, args, 5)), ["no_bin_day_confirmed"], `${name}: an unknown code`)
        assert.deepStrictEqual(reasons(yield* ask(declared, DECEMBER, name, args, 6)), ["no_bin_day_confirmed"], `${name}: a drop-off`)
        assert.deepStrictEqual(reasons(yield* ask(declared, DECEMBER, name, args, 7)), ["no_bin_day_confirmed"], `${name}: the tree day today`)
      }))

    it.effect(`${name}: every answer is as before where the home's municipality does not declare it`, () =>
      Effect.gen(function*() {
        for (const houseNumber of [1, 2, 3, 4, 5, 6, 7]) {
          const before = yield* ask(undeclared, DECEMBER, name, args, houseNumber)
          assert.notInclude(reasons(before), "no_bin_day_confirmed", `${name} at ${houseNumber}, undeclared`)
          assert.deepStrictEqual(yield* ask(elsewhere, DECEMBER, name, args, houseNumber), before, `${name} at ${houseNumber}`)
          // Where it is declared, the only difference is the one undated schedule.
          const { unresolved_schedules: _, ...rest } = yield* ask(declared, DECEMBER, name, args, houseNumber)
          const { unresolved_schedules: __, ...restBefore } = before
          assert.deepStrictEqual(rest, restBefore, `${name} at ${houseNumber}, besides the schedule`)
        }
      }))
  }

  it.effect("declaring it changes no cache version: it is read when the question is answered", () =>
    Effect.gen(function*() {
      const api = yield* Burgerportaal
      const before = toCollector(fixture(), api).cacheVersion
      assert.strictEqual(toCollector(fixture([TESTGEMEENTE]), api).cacheVersion, before)
      assert.strictEqual(toCollector(fixture([ANDERDORP]), api).cacheVersion, before)
    }).pipe(Effect.provide(Burgerportaal.layerTest(homes))))

  it.effect("the schedule a resident's assistant gets: never 'nothing goes out', no day guessed, no bin claimed", () =>
    Effect.gen(function*() {
      const answer = yield* ask(declared, DECEMBER, "get_bins_to_put_out", {}, 1)
      assert.deepStrictEqual([answer["put_out_tonight"], answer["put_out_tomorrow"], answer["collected_today"]], [[], [], []])
      assert.strictEqual(answer["calendar_known_until"], "2027-01-09")
      const [schedule] = answer["unresolved_schedules"] as ReadonlyArray<Record<string, unknown>>
      assert.deepStrictEqual(schedule, {
        type: "BIN_COLLECTIONS",
        label: "bin collection days for this address",
        dutch_name: "ophaaldagen van de containers",
        reason: "no_bin_day_confirmed",
        message: "Kliko can confirm no regular bin day ahead for this address. Days the collector does list, such as a " +
          "Christmas-tree day, are shown as usual; one of a type Kliko does not know may be a bin. The bin days may not be " +
          "published yet, or the home may have no kerbside bins. Never say nothing goes out and never guess a day: tell " +
          "the resident to check with the collector."
      })
    }))

  it.effect("the message stays true beside a day of a type Kliko does not know, and beside a drop-off", () =>
    Effect.gen(function*() {
      const unknown = yield* ask(declared, DECEMBER, "get_upcoming_pickups", { days: 7 }, 5)
      assert.deepStrictEqual((unknown["pickups"] as ReadonlyArray<{ readonly type: string }>).map((p) => p.type), ["ONBEKEND"])
      const dropOff = yield* ask(declared, DECEMBER, "get_upcoming_pickups", { days: 7 }, 6)
      assert.deepStrictEqual((dropOff["pickups"] as ReadonlyArray<{ readonly type: string }>).map((p) => p.type), ["MOBILE_DROP_OFF"])
      for (const answer of [unknown, dropOff]) {
        const [schedule] = answer["unresolved_schedules"] as ReadonlyArray<{ readonly message: string }>
        assert.notInclude(schedule?.message ?? "", "at most a Christmas-tree day")
        assert.include(schedule?.message ?? "", "Days the collector does list")
        // Every tool shows the listed days under its own fields (get_bins_to_put_out has no `pickups`): none is named.
        assert.notInclude(schedule?.message ?? "", "pickups")
        assert.include(schedule?.message ?? "", "one of a type Kliko does not know may be a bin")
      }
    }))

  it.effect("on the tree day itself: the tree is collected today, and the warning stays", () =>
    Effect.gen(function*() {
      const answer = yield* ask(declared, DECEMBER, "get_bins_to_put_out", {}, 7)
      assert.deepStrictEqual((answer["collected_today"] as ReadonlyArray<{ readonly type: string }>).map((p) => p.type), ["TREE"])
      assert.deepStrictEqual(reasons(answer), ["no_bin_day_confirmed"])
    }))

  it.effect("a home that lists nothing, under Leiden's Unproven rule, stays the collector's noDays answer and gets no such schedule", () =>
    Effect.gen(function*() {
      for (const [name, args] of PICKUP_TOOLS) {
        const answer = yield* askAny(unproven, DECEMBER, name, args, 3)
        assert.notInclude(JSON.stringify(answer), "no_bin_day_confirmed", name)
        // The collector's "no days listed" (`noDays`), which already says never to say nothing is collected.
        assert.isTrue(answer.isError, name)
        assert.include(JSON.stringify(answer.content), '\\"reason\\":\\"noDays\\"', name)
        assert.include(JSON.stringify(answer.content), "Never say nothing is collected", name)
      }
      // A tree-only home there still gets it: Unproven decides only a calendar with nothing listed.
      assert.deepStrictEqual(reasons(yield* ask(unproven, DECEMBER, "get_bins_to_put_out", {}, 1)), ["no_bin_day_confirmed"])
    }))

  it.effect("after the tree day, and from a calendar cached before it, the warning stays", () =>
    Effect.gen(function*() {
      // 10 January: the fake still lists 9 January, as a calendar cached on 27 December would. Days before today
      // are not counted, so this answers as a fresh calendar listing nothing (3) does.
      for (const [name, args] of PICKUP_TOOLS) {
        assert.deepStrictEqual(reasons(yield* ask(declared, "2027-01-10T18:00:00Z", name, args, 1)), ["no_bin_day_confirmed"], name)
        assert.deepStrictEqual(reasons(yield* ask(declared, "2027-01-10T18:00:00Z", name, args, 3)), ["no_bin_day_confirmed"], name)
      }
      // 29 December: home 4's residual-waste day (28 December) has passed; only its tree day is ahead.
      assert.deepStrictEqual(reasons(yield* ask(declared, "2026-12-29T18:00:00Z", "get_bins_to_put_out", {}, 4)), ["no_bin_day_confirmed"])
    }))
})
