/**
 * What Utrecht's homes would hear if Utrecht were served with the partial coverage proposed for the owner's decision
 * (see packages/burgerportaal/VERIFICATION.md, "Gemeente Utrecht"), over HTTP through the real BurgerPortaal SDK.
 * Utrecht itself stays left out: its registry entry serves nothing and declares nothing, and the test asserts that.
 *
 * The fixture is Utrecht's own registry entry (its code table, no put-out rule, `Unproven` for an empty calendar),
 * serving Testgemeente instead, with the two declarations the proposal adds: `treeDayOnly` (a home with no regular bin
 * day ahead is told Kliko can't confirm one) and `endsBeforeTree` (a bin whose last listed day comes before the home's
 * tree day is a collection without further days: "check with the collector or the municipality"). The portal lists days
 * from today only, so in January a home whose paper stopped in December lists exactly what a home that never had paper
 * lists. Kliko then says nothing about paper: a known gap, pinned below, for the owner.
 */
import { assert, describe, it } from "@effect/vitest"
import { Burgerportaal, Registry, Testing, toCollector } from "@kliko/burgerportaal"
import { Calendar, Municipality, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { TestClock } from "effect/testing"
import { connect, serve } from "./harness.ts"

const TESTGEMEENTE = Municipality.make("9001", "Testgemeente")
const UTRECHT_CODE = "0344"
const ORGANISATION = "900100000000000003"

const UTRECHT = Registry.entries.find((entry) => entry.id === "gemeente-utrecht")!

/** Utrecht's entry serving Testgemeente, with what the proposal declares. */
const fixture = (declare: { readonly treeDayOnly: boolean; readonly endsBeforeTree: boolean }): Registry.Entry => {
  const { treeDayOnly: _t, endsBeforeTree: _e, ...entry } = UTRECHT
  return {
    ...entry,
    organisationId: ORGANISATION,
    served: [TESTGEMEENTE],
    excluded: [],
    starts: [],
    ...(declare.treeDayOnly ? { treeDayOnly: [{ municipality: TESTGEMEENTE }] } : {}),
    ...(declare.endsBeforeTree ? { endsBeforeTree: [{ municipality: TESTGEMEENTE }] } : {})
  }
}

const weekly = (fraction: string, from: string, to: string) => Testing.every(from, 7, to).map((date) => ({ date, fraction }))

const unit = (houseNumber: number, pickups: ReadonlyArray<{ readonly date: string; readonly fraction: string }>) => ({
  postCode: "0000ZZ",
  houseNumber,
  addition: "",
  municipalityId: TESTGEMEENTE.code,
  pickups
})

/**
 * As the portal lists them on 27 December 2026, from today, with Utrecht's codes (`GFT`, `PK`, `RST`, `KERST`; tree
 * days fall in 11 to 22 January 2027). Asked later, the fake still lists the same days, as a calendar stored in
 * December and served then would:
 * 1 a full calendar: residual waste, GFT and paper in both years, and the tree;
 * 2 only its tree day (a flat on shared containers, a home whose bins are not published, or, from New Year, home 4);
 * 3 nothing at all (shared containers, a calendar not published, or a tree-only home after the tree period);
 * 4 residual waste and paper in December 2026 only, then its tree day;
 * 5 GFT in both years, paper in December 2026 only, and the tree;
 * 6 home 5 as the portal lists it from 31 December, which is also every home with GFT and no paper bin;
 * 7 GFT only through 12 January, and the tree on the 14th;
 * 8 a drop-off code Utrecht has never dated (`KGA`), and the tree.
 */
const homes = {
  [ORGANISATION]: [
    unit(1, [
      ...weekly("GFT", "2026-12-29", "2027-12-28"),
      ...weekly("RST", "2026-12-28", "2027-12-27").filter((_, i) => i % 2 === 0),
      ...weekly("PK", "2027-01-05", "2027-12-28").filter((_, i) => i % 4 === 0),
      { date: "2027-01-13", fraction: "KERST" }
    ]),
    unit(2, [{ date: "2027-01-13", fraction: "KERST" }]),
    unit(3, []),
    unit(4, [{ date: "2026-12-28", fraction: "RST" }, { date: "2026-12-30", fraction: "PK" }, { date: "2027-01-15", fraction: "KERST" }]),
    unit(5, [...weekly("GFT", "2026-12-29", "2027-12-28"), { date: "2026-12-30", fraction: "PK" }, { date: "2027-01-13", fraction: "KERST" }]),
    unit(6, [...weekly("GFT", "2026-12-29", "2027-12-28"), { date: "2027-01-13", fraction: "KERST" }]),
    unit(7, [{ date: "2026-12-29", fraction: "GFT" }, { date: "2027-01-12", fraction: "GFT" }, { date: "2027-01-14", fraction: "KERST" }]),
    unit(8, [{ date: "2027-01-09", fraction: "KGA" }, { date: "2027-01-13", fraction: "KERST" }])
  ]
}

const stackFor = (entry: Registry.Entry, municipality: Municipality.Municipality = TESTGEMEENTE) =>
  Calendar.layer(Effect.map(Effect.service(Burgerportaal), (api) => [toCollector(entry, api)] as const)).pipe(
    Layer.provide(Burgerportaal.layerTest(homes)),
    Layer.provide(ResponseCache.layerNone),
    Layer.provide(CoreTesting.layerLocator({ "0000ZZ": [municipality] }))
  )

/** The proposal: both declarations. */
const proposed = stackFor(fixture({ treeDayOnly: true, endsBeforeTree: true }))
/** Today's code with Utrecht's entry served as it is: no declaration. */
const plain = stackFor(fixture({ treeDayOnly: false, endsBeforeTree: false }))

const PICKUP_TOOLS: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
  ["get_bins_to_put_out", {}],
  ["get_next_pickup", {}],
  ["get_pickups_on_date", { date: "2027-01-13" }],
  ["get_upcoming_pickups", { days: 7 }],
  ["get_pickup_calendar", { months: 1 }]
]

/** The answer as served, an error answer included. */
const askAny = (calendar: Layer.Layer<Calendar.Calendar>, iso: string, name: string, args: Record<string, unknown>, houseNumber: number) =>
  Effect.gen(function*() {
    yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))
    const client = yield* connect(yield* serve({ calendar }))
    const tool = (yield* client.listTools()).find((t) => t.name === name)
    assert.isDefined(tool, name)
    const result = yield* client.callTool({ tool: tool!, arguments: { postcode: "0000ZZ", house_number: houseNumber, ...args } })
    return { isError: result.isError === true, structured: (result.structuredContent ?? null) as Record<string, unknown> | null, content: result.content }
  }).pipe(Effect.scoped)

const ask = (calendar: Layer.Layer<Calendar.Calendar>, iso: string, name: string, args: Record<string, unknown>, houseNumber: number) =>
  Effect.map(askAny(calendar, iso, name, args, houseNumber), (answer) => {
    assert.isFalse(answer.isError, `${name} at ${houseNumber}: ${JSON.stringify(answer.content)}`)
    return answer.structured!
  })

/** Each undated schedule as `TYPE:reason`. */
const schedules = (answer: Record<string, unknown>) =>
  ((answer["unresolved_schedules"] ?? []) as ReadonlyArray<{ readonly type: string; readonly reason: string }>).map((u) => `${u.type}:${u.reason}`)

/** What every pickup tool says about one home at one moment, undated schedules only; never a partial_calendar. */
const warnings = (calendar: Layer.Layer<Calendar.Calendar>, iso: string, houseNumber: number) =>
  Effect.gen(function*() {
    const out: Array<string> = []
    for (const [name, args] of PICKUP_TOOLS) {
      const answer = yield* ask(calendar, iso, name, args, houseNumber)
      assert.isUndefined(answer["partial_calendar"], name)
      out.push(`${name}: ${schedules(answer).join(", ")}`)
    }
    return out
  })

/** The same line for every pickup tool. */
const all = (...said: ReadonlyArray<string>) => PICKUP_TOOLS.map(([name]) => `${name}: ${said.join(", ")}`)

const NO_BIN = "BIN_COLLECTIONS:no_bin_day_confirmed"
const PAPER = "PAPER:no_further_days"
const GREY = "GREY:no_further_days"
const GREEN = "GREEN:no_further_days"

const DECEMBER = "2026-12-27T18:00:00Z"
const JANUARY = "2027-01-05T18:00:00Z"

describe("MCP: Utrecht under the proposed partial coverage (a fixture; Utrecht stays left out)", () => {
  it.effect("Utrecht's own entry still serves nothing and declares nothing, and its homes are answered as left out", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(UTRECHT.served, [])
      assert.deepStrictEqual(UTRECHT.excluded.map((x) => x.municipality.code), [UTRECHT_CODE])
      assert.isUndefined(UTRECHT.treeDayOnly)
      assert.isUndefined(UTRECHT.endsBeforeTree)
      assert.strictEqual(UTRECHT.emptyCalendar, "Unproven")
      // The fixture keeps Utrecht's code table and its lack of a put-out rule.
      assert.deepStrictEqual(fixture({ treeDayOnly: true, endsBeforeTree: true }).codes, { GFT: "GREEN", PK: "PAPER", RST: "GREY", KERST: "TREE" })
      assert.deepStrictEqual(fixture({ treeDayOnly: true, endsBeforeTree: true }).putOut, { everywhere: {}, byMunicipality: {} })
      const production = stackFor(UTRECHT, Municipality.make(UTRECHT_CODE, "Utrecht"))
      for (const [name, args] of PICKUP_TOOLS) {
        const answer = yield* askAny(production, DECEMBER, name, args, 1)
        assert.isTrue(answer.isError, name)
        assert.include(JSON.stringify(answer.content), UTRECHT.excluded[0]!.reason.slice(0, 40), name)
      }
    }))

  it.effect("(a) a full calendar: the days as listed, no put-out time (Utrecht states none), nothing undated", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* warnings(proposed, DECEMBER, 1), all())
      assert.deepStrictEqual(yield* warnings(proposed, JANUARY, 1), all())
      const week = yield* ask(proposed, DECEMBER, "get_upcoming_pickups", { days: 7 }, 1)
      assert.deepStrictEqual(
        (week["pickups"] as ReadonlyArray<Record<string, unknown>>).map((p) => [p["date"], p["type"], "put_out" in p]),
        [["2026-12-28", "GREY", false], ["2026-12-29", "GREEN", false]]
      )
    }))

  it.effect("(d) only a tree day: the tree is named and every tool warns that no bin day is confirmed", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* warnings(proposed, DECEMBER, 2), all(NO_BIN))
      const onDate = yield* ask(proposed, DECEMBER, "get_pickups_on_date", { date: "2027-01-13" }, 2)
      assert.deepStrictEqual((onDate["pickups"] as ReadonlyArray<{ readonly type: string }>).map((p) => p.type), ["TREE"])
    }))

  it.effect("(c, g) nothing listed: every pickup tool answers that Kliko can't read the calendar, never 'no pickups'", () =>
    Effect.gen(function*() {
      for (const [name, args] of PICKUP_TOOLS) {
        const answer = yield* askAny(proposed, DECEMBER, name, args, 3)
        assert.isTrue(answer.isError, name)
        assert.include(JSON.stringify(answer.content), '\\"reason\\":\\"noDays\\"', name)
        assert.include(JSON.stringify(answer.content), "Never say nothing is collected", name)
      }
    }))

  it.effect("(b) bins that end before the tree day: a day in between is never a bare 'nothing'", () =>
    Effect.gen(function*() {
      // 27 December: residual waste tomorrow, paper on the 30th, the tree on 15 January. Both bins end before it.
      assert.deepStrictEqual(yield* warnings(proposed, DECEMBER, 4), all(GREY, PAPER))
      const between = yield* ask(proposed, DECEMBER, "get_pickups_on_date", { date: "2027-01-05" }, 4)
      assert.deepStrictEqual([between["pickups"], between["calendar_known_until"]], [[], "2027-01-15"])
      const [grey] = between["unresolved_schedules"] as ReadonlyArray<Record<string, unknown>>
      assert.deepStrictEqual(grey, {
        type: "GREY",
        label: "residual waste (grey bin)",
        dutch_name: "restafval",
        reason: "no_further_days",
        message: "The collector's calendar for this address runs on past the last day it lists for this collection, if it lists any. " +
          "The days it does list hold, also any outside this answer. After the last one Kliko does not know whether the collection goes on, " +
          "moves to another day or stops: never say it is no longer collected. Tell the resident to check with the collector " +
          "or the municipality."
      })
      // Today's code: the same empty day with nothing undated, inside calendar_known_until.
      const before = yield* ask(plain, DECEMBER, "get_pickups_on_date", { date: "2027-01-05" }, 4)
      assert.deepStrictEqual([before["pickups"], before["unresolved_schedules"]], [[], undefined])
      // GFT only through 12 January, tree on the 14th: the same before and after its last GFT day.
      assert.deepStrictEqual(yield* warnings(proposed, DECEMBER, 7), all(GREEN))
      assert.deepStrictEqual(yield* warnings(proposed, "2027-01-13T18:00:00Z", 7), all(GREEN, NO_BIN))
    }))

  it.effect("(b) the same home in January: from a calendar stored in December, and as the portal lists it fresh", () =>
    Effect.gen(function*() {
      // Stored in December: its December days are still in it, before its tree day, so both bins stay undated.
      assert.deepStrictEqual(yield* warnings(proposed, JANUARY, 4), all(GREY, PAPER, NO_BIN))
      // Fresh in January it lists its tree day only, as home 2 does: the warning.
      assert.deepStrictEqual(yield* warnings(proposed, JANUARY, 2), all(NO_BIN))
    }))

  it.effect("(f) paper ends in December while GFT goes on: undated while its last day is listed; then a known gap", () =>
    Effect.gen(function*() {
      // 27 December: the last paper day (30 December) comes before the tree day, so paper is undated already.
      assert.deepStrictEqual(yield* warnings(proposed, DECEMBER, 5), all(PAPER))
      // 5 January from a calendar stored in December: the same.
      assert.deepStrictEqual(yield* warnings(proposed, JANUARY, 5), all(PAPER))
      // KNOWN GAP, for the owner: as the portal lists it fresh from 31 December (GFT and the tree, no paper), the home
      // lists exactly what a home without a paper bin lists, and every tool says nothing about paper.
      assert.deepStrictEqual(yield* warnings(proposed, JANUARY, 6), all())
      const week = yield* ask(proposed, JANUARY, "get_upcoming_pickups", { days: 7 }, 6)
      assert.deepStrictEqual(
        (week["pickups"] as ReadonlyArray<{ readonly date: string; readonly type: string }>).map((p) => [p.date, p.type]),
        [["2027-01-05", "GREEN"], ["2027-01-12", "GREEN"]]
      )
      const paper = yield* ask(proposed, JANUARY, "get_next_pickup", { type: "PAPER" }, 6)
      assert.deepStrictEqual([paper["next"], paper["unresolved_schedules"]], [null, undefined])
    }))

  it.effect("(e) a drop-off code Utrecht has never dated: 'check with your collector', and every tool warns", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* warnings(proposed, DECEMBER, 8), all(NO_BIN))
      const on = yield* ask(proposed, "2027-01-09T07:00:00Z", "get_bins_to_put_out", {}, 8)
      assert.deepStrictEqual((on["check_with_collector"] as ReadonlyArray<{ readonly type: string }>).map((p) => p.type), ["KGA"])
      assert.deepStrictEqual(on["collected_today"], [])
    }))

  it.effect("the proposal only adds: every answer is today's, besides the undated schedules", () =>
    Effect.gen(function*() {
      for (const iso of [DECEMBER, JANUARY]) {
        for (const houseNumber of [1, 2, 4, 5, 6, 7, 8]) {
          for (const [name, args] of PICKUP_TOOLS) {
            const { unresolved_schedules: _a, ...withProposal } = yield* ask(proposed, iso, name, args, houseNumber)
            const before = yield* ask(plain, iso, name, args, houseNumber)
            assert.isUndefined(before["unresolved_schedules"], `${name} at ${houseNumber}`)
            assert.deepStrictEqual(withProposal, before, `${name} at ${houseNumber} on ${iso}`)
          }
        }
      }
    }))
})
