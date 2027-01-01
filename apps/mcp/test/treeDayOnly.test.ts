/**
 * A home whose collector's calendar lists nothing ahead but its Christmas-tree day (`Coverage.treeDayOnly`, declared
 * by Leiden's BurgerPortaal entry once admitted), over HTTP through the real BurgerPortaal SDK with a fixture entry,
 * not Leiden's. Every pickup tool's answer at a home with no regular bin day ahead carries one `no_bin_day_confirmed` schedule, so the model never says nothing goes
 * out. Decided over the home's calendar from today to a year ahead: a bin day after the asked days keeps it away, and
 * a home whose tree day has passed, or that lists nothing at all, keeps it. An entry that does not declare it for the
 * home's municipality answers exactly as before.
 *
 * The last block runs the same over Groningen's own code table and its `Unproven` rule for an empty calendar: a home
 * with only a chemical-waste or Christmas-tree day, and one whose bin days end in December, before, on and after its
 * last bin day. It pins what Kliko answers today, for the owner's decision on Groningen.
 */
import { assert, describe, it } from "@effect/vitest"
import { Burgerportaal, Registry, toCollector } from "@kliko/burgerportaal"
import { Calendar, Municipality, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import * as Arr from "effect/Array"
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

/**
 * Groningen's own code table and empty-calendar rule (`Unproven`), from its registry entry, with the warning declared
 * for Testgemeente: RESTAFVAL, GFT and PAPIER are bins; KCA and KERSTBOMEN have no rule, so they are types Kliko does
 * not know. Evidence for the owner's decision on Groningen, not a decision: the entry declares nothing today.
 */
const GRONINGEN = Registry.entries.find((entry) => entry.id === "gemeente-groningen")!
const GRONINGEN_PUT_OUT = GRONINGEN.putOut.byMunicipality["0014"]!["GFT"]!
const GRONINGEN_ORGANISATION = "900100000000000002"
const groningenFixture: Registry.Entry = {
  ...GRONINGEN,
  organisationId: GRONINGEN_ORGANISATION,
  served: [TESTGEMEENTE],
  excluded: [],
  starts: [],
  putOut: { everywhere: {}, byMunicipality: { [TESTGEMEENTE.code]: GRONINGEN.putOut.byMunicipality["0014"]! } },
  treeDayOnly: [{ municipality: TESTGEMEENTE }]
}

/**
 * 11 only a chemical-waste day (KCA); 12 only a Christmas-tree day under Groningen's code (KERSTBOMEN); 13 bin days in
 * December 2026 and none in 2027, its last on 30 December, still listed after that day as a calendar cached on or
 * before 30 December would be (the API itself lists days from today only: packages/burgerportaal/README.md); 14 that
 * home once the API lists nothing at all, which by the README is the case from 31 December on; 15 both the
 * chemical-waste and the Christmas-tree day and no bin; 16 bins in both years, beside a chemical-waste day.
 */
const groningenHomes = {
  [GRONINGEN_ORGANISATION]: [
    unit(11, [{ date: "2026-12-29", fraction: "KCA" }]),
    unit(12, [{ date: "2027-01-09", fraction: "KERSTBOMEN" }]),
    unit(13, [{ date: "2026-12-16", fraction: "RESTAFVAL" }, { date: "2026-12-22", fraction: "PAPIER" }, { date: "2026-12-30", fraction: "GFT" }]),
    unit(14, []),
    unit(15, [{ date: "2026-12-29", fraction: "KCA" }, { date: "2027-01-09", fraction: "KERSTBOMEN" }]),
    unit(16, [
      { date: "2026-12-29", fraction: "KCA" },
      { date: "2026-12-30", fraction: "GFT" },
      { date: "2027-01-05", fraction: "RESTAFVAL" },
      { date: "2027-01-12", fraction: "PAPIER" }
    ])
  ]
}

const groningen = Calendar.layer(Effect.map(Effect.service(Burgerportaal), (api) => [toCollector(groningenFixture, api)] as const)).pipe(
  Layer.provide(Burgerportaal.layerTest(groningenHomes)),
  Layer.provide(ResponseCache.layerNone),
  Layer.provide(CoreTesting.layerLocator({ "0000ZZ": [TESTGEMEENTE] }))
)

const NO_BIN_DAY = [{
  type: "BIN_COLLECTIONS",
  label: "bin collection days for this address",
  dutch_name: "ophaaldagen van de containers",
  reason: "no_bin_day_confirmed",
  message: "Kliko can confirm no regular bin day ahead for this address. Other days the collector lists, such as a " +
    "Christmas-tree day, are in pickups; one of a type Kliko does not know may be a bin. The bin days may not be " +
    "published yet, or the home may have no kerbside bins. Never say nothing goes out and never guess a day: tell " +
    "the resident to check with the collector."
}]
const SOURCE = "Calendar from Gemeente Groningen through 21south's BurgerPortaal, read by Kliko. Kliko is not affiliated with either."
/** A day of a type Groningen's table leaves unmapped. */
const unmapped = (type: string, date: string, weekday: string, days: number) => ({
  date,
  weekday,
  type,
  label: `another collection the collector calls ${type}: Kliko doesn't know whether to put it out or bring it in`,
  dutch_name: null,
  days_from_today: days
})
const lastGreen = (days: number) => ({
  date: "2026-12-30",
  weekday: "Wednesday",
  type: "GREEN",
  label: "garden and food waste (green bin)",
  dutch_name: "gft",
  days_from_today: days,
  put_out: GRONINGEN_PUT_OUT.instruction,
  put_out_from: GRONINGEN_PUT_OUT.earliest
})

/** Every pickup tool's whole answer at one home and moment; `get_pickups_on_date` asks 5 January 2027. */
const answers = (houseNumber: number, iso: string) =>
  Effect.gen(function*() {
    const out: Record<string, unknown> = {}
    for (const [name, args] of [...PICKUP_TOOLS.filter(([n]) => n !== "get_pickups_on_date"), ["get_pickups_on_date", { date: "2027-01-05" }] as const]) {
      out[name] = yield* ask(groningen, iso, name, args, houseNumber)
    }
    return out
  })

/** What every pickup tool answers, from the parts each one shows: `ahead` is the month's pickups, `week` the next 7 days' if fewer. */
const expected = (
  houseNumber: number,
  today: string,
  to: string,
  knownUntil: string,
  ahead: ReadonlyArray<Record<string, unknown>>,
  parts: { readonly unresolved: boolean; readonly tonight?: ReadonlyArray<unknown>; readonly today?: ReadonlyArray<unknown>; readonly check?: ReadonlyArray<unknown>; readonly next?: unknown; readonly onDate?: ReadonlyArray<unknown>; readonly week?: ReadonlyArray<unknown> }
) => {
  const address = `Teststraat ${houseNumber}, 0000ZZ Testdorp`
  const warn = parts.unresolved ? { unresolved_schedules: NO_BIN_DAY } : {}
  const months = Arr.map(
    Arr.dedupe(Arr.map(ahead, (p) => String(p["date"]).slice(0, 7))),
    (month) => ({ month, pickups: ahead.filter((p) => String(p["date"]).startsWith(month)) })
  )
  return {
    get_bins_to_put_out: {
      address,
      today,
      source: SOURCE,
      put_out_tonight: parts.tonight ?? [],
      put_out_tomorrow: [],
      collected_today: parts.today ?? [],
      calendar_known_until: knownUntil,
      mobile_drop_off: [],
      check_with_collector: parts.check ?? [],
      ...warn
    },
    get_next_pickup: { address, today, next: parts.next ?? null, calendar_known_until: knownUntil, ...warn, source: SOURCE },
    get_upcoming_pickups: { address, today, pickups: parts.week ?? ahead, calendar_known_until: knownUntil, ...warn, source: SOURCE },
    get_pickup_calendar: { address, from: today, to, months, calendar_known_until: knownUntil, ...warn, source: SOURCE },
    get_pickups_on_date: { address, date: "2027-01-05", pickups: parts.onDate ?? [], calendar_known_until: knownUntil, ...warn, source: SOURCE }
  }
}

describe("MCP: Groningen's codes, with the warning declared", () => {
  it.effect("the fixture keeps Groningen's code table and its rule for an empty calendar", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(groningenFixture.codes, { RESTAFVAL: { kerbside: "Restafval & Plastic" }, GFT: "GREEN", PAPIER: "PAPER" })
      assert.strictEqual(groningenFixture.emptyCalendar, "Unproven")
      assert.isUndefined(GRONINGEN.treeDayOnly)
    }))

  it.effect("a home with only a chemical-waste day: every tool warns, and the KCA day is 'check with your collector'", () =>
    Effect.gen(function*() {
      const kca = (days: number) => unmapped("KCA", "2026-12-29", "Tuesday", days)
      // Two days before it: get_next_pickup has no next, and the KCA day is only in the lists that show pickups.
      assert.deepStrictEqual(
        yield* answers(11, "2026-12-27T18:00:00Z"),
        expected(11, "2026-12-27", "2027-01-27", "2026-12-29", [kca(2)], { unresolved: true })
      )
      // On the day: under check_with_collector, never put out.
      assert.deepStrictEqual(
        yield* answers(11, "2026-12-29T07:00:00Z"),
        expected(11, "2026-12-29", "2027-01-29", "2026-12-29", [kca(0)], { unresolved: true, check: [kca(0)] })
      )
    }))

  it.effect("a home with only Groningen's Christmas-tree code: an unknown type, so every tool warns", () =>
    Effect.gen(function*() {
      const tree = unmapped("KERSTBOMEN", "2027-01-09", "Saturday", 13)
      assert.deepStrictEqual(
        yield* answers(12, "2026-12-27T18:00:00Z"),
        expected(12, "2026-12-27", "2027-01-27", "2027-01-09", [tree], { unresolved: true, week: [] })
      )
      // The 7 days asked above end before the tree day. The default window (14 days) and the tree day itself list it,
      // still as an unknown type, never as a tree.
      assert.deepStrictEqual(yield* ask(groningen, "2026-12-27T18:00:00Z", "get_upcoming_pickups", {}, 12), {
        address: "Teststraat 12, 0000ZZ Testdorp",
        today: "2026-12-27",
        pickups: [tree],
        calendar_known_until: "2027-01-09",
        unresolved_schedules: NO_BIN_DAY,
        source: SOURCE
      })
      assert.deepStrictEqual(yield* ask(groningen, "2026-12-27T18:00:00Z", "get_pickups_on_date", { date: "2027-01-09" }, 12), {
        address: "Teststraat 12, 0000ZZ Testdorp",
        date: "2027-01-09",
        pickups: [tree],
        calendar_known_until: "2027-01-09",
        unresolved_schedules: NO_BIN_DAY,
        source: SOURCE
      })
    }))

  it.effect("a home with a chemical-waste and a Christmas-tree day: every tool warns, before and between the two", () =>
    Effect.gen(function*() {
      const kca = (days: number) => unmapped("KCA", "2026-12-29", "Tuesday", days)
      const tree = (days: number) => unmapped("KERSTBOMEN", "2027-01-09", "Saturday", days)
      // The 7 days get_upcoming_pickups asks end before the tree day.
      assert.deepStrictEqual(
        yield* answers(15, "2026-12-27T18:00:00Z"),
        expected(15, "2026-12-27", "2027-01-27", "2027-01-09", [kca(2), tree(13)], { unresolved: true, week: [kca(2)] })
      )
      // After the chemical-waste day, on the tree day: only that is left, to check with the collector.
      assert.deepStrictEqual(
        yield* answers(15, "2027-01-09T07:00:00Z"),
        expected(15, "2027-01-09", "2027-02-09", "2027-01-09", [tree(0)], { unresolved: true, check: [tree(0)] })
      )
    }))

  it.effect("a home with bins in both years: every tool names them, and none warns", () =>
    Effect.gen(function*() {
      const rule = { put_out: GRONINGEN_PUT_OUT.instruction, put_out_from: GRONINGEN_PUT_OUT.earliest }
      const kca = unmapped("KCA", "2026-12-29", "Tuesday", 0)
      const residual = {
        date: "2027-01-05",
        weekday: "Tuesday",
        type: "Restafval & Plastic",
        label: "Restafval & Plastic: collected at the door, put it out like a bin",
        dutch_name: "Restafval & Plastic",
        days_from_today: 7,
        ...rule
      }
      const paper = { date: "2027-01-12", weekday: "Tuesday", type: "PAPER", label: "paper and cardboard", dutch_name: "papier", days_from_today: 14, ...rule }
      const green = lastGreen(1)
      // The evening before the GFT day, which is also the chemical-waste day.
      assert.deepStrictEqual(
        yield* answers(16, "2026-12-29T18:00:00Z"),
        expected(16, "2026-12-29", "2027-01-29", "2027-01-12", [kca, green, residual, paper], {
          unresolved: false,
          next: green,
          week: [kca, green, residual],
          onDate: [residual],
          tonight: [{ ...green, not_before_now: true }],
          check: [kca]
        })
      )
    }))

  it.effect("a home whose bin days end in December: no warning while one is ahead, every tool warns after it", () =>
    Effect.gen(function*() {
      // 27 December: its last bin day (30 December) is ahead, so nothing warns. 5 January answers an empty day, and
      // the calendar has no January, with only calendar_known_until to say Kliko knows nothing after 30 December.
      assert.deepStrictEqual(
        yield* answers(13, "2026-12-27T18:00:00Z"),
        expected(13, "2026-12-27", "2027-01-27", "2026-12-30", [lastGreen(3)], { unresolved: false, next: lastGreen(3) })
      )
      // The evening before it: the GFT bin goes out tonight. Still no warning.
      assert.deepStrictEqual(
        yield* answers(13, "2026-12-29T18:00:00Z"),
        expected(13, "2026-12-29", "2027-01-29", "2026-12-30", [lastGreen(1)], {
          unresolved: false,
          next: lastGreen(1),
          tonight: [{ ...lastGreen(1), not_before_now: true }]
        })
      )
      // On it: collected today. Still no warning, since the day counts as ahead.
      assert.deepStrictEqual(
        yield* answers(13, "2026-12-30T07:00:00Z"),
        expected(13, "2026-12-30", "2027-01-30", "2026-12-30", [lastGreen(0)], {
          unresolved: false,
          next: lastGreen(0),
          today: [lastGreen(0)]
        })
      )
      // The day after it, and in January, from a calendar cached on or before 30 December: every tool warns.
      assert.deepStrictEqual(
        yield* answers(13, "2026-12-31T18:00:00Z"),
        expected(13, "2026-12-31", "2027-01-31", "2026-12-30", [], { unresolved: true })
      )
      assert.deepStrictEqual(
        yield* answers(13, "2027-01-05T18:00:00Z"),
        expected(13, "2027-01-05", "2027-02-05", "2026-12-30", [], { unresolved: true })
      )
    }))

  it.effect("that home once the portal lists nothing: Groningen's Unproven rule answers noDays, never the warning", () =>
    Effect.gen(function*() {
      for (const [name, args] of PICKUP_TOOLS) {
        const answer = yield* askAny(groningen, "2027-01-05T18:00:00Z", name, args, 14)
        assert.isTrue(answer.isError, name)
        assert.isNull(answer.structured, name)
        const [content] = answer.content as ReadonlyArray<{ readonly type: string; readonly text: string }>
        assert.deepStrictEqual(JSON.parse(content!.text), {
          error: "Kliko cannot read Gemeente Groningen's calendar for this address.",
          hint: "Trying again will not help; point the user to Gemeente Groningen's own calendar. Never say nothing is " +
            "collected there. The user can report it at https://github.com/nkootstra/kliko/issues (issues are public: " +
            "name the municipality, never the postcode or house number).",
          reason: "noDays"
        }, name)
      }
    }))
})
