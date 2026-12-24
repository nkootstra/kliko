/**
 * Amsterdam's four-weekly paper lists with their year (`Data 2027 : …`, from 24 December 2026), through the MCP
 * tools. The list says nothing about the bin's last days of 2026, so until 1 January 2027 paper is a collection
 * Kliko cannot date, never 2027 days with an empty end of December; from 1 January it has exactly the listed days.
 */
import { assert, describe, it } from "@effect/vitest"
import { Amsterdam, type Testing as AmsterdamTesting } from "@kliko/amsterdam"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as KeyValueStore from "effect/persistence/KeyValueStore"
import { TestClock } from "effect/testing"
import { calendarWith, connect, OWNER_TOKEN, serve } from "./harness.ts"

const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))

/** The four texts Amsterdam serves, as it writes them (the third with its trailing space). */
const ROUTES = [
  "Data 2027 : 1-1 / 29-1 / 26-2 / 26-3 / 23-4 / 21-5 / 18-6 / 16-7 / 13-8 / 10-9 / 8-10 / 5-11 / 3-12 / 31-12",
  "Data 2027 : 8-1 / 5-2 / 5-3 / 2-4 / 30-4 / 28-5 / 25-6 / 23-7 / 20-8 / 17-9 / 15-10 / 12-11 / 10-12",
  "Data 2027 : 15-1 / 12-2 / 12-3 / 9-4 / 7-5 / 4-6 / 2-7 / 30-7 / 27-8 / 24-9 / 22-10 / 19-11 / 17-12 ",
  "Data 2027 : 22-1 / 19-2 / 19-3 / 16-4 / 14-5 / 11-6 / 9-7 / 6-8 / 3-9 / 1-10 / 29-10 / 26-11 / 24-12"
] as const

const paper = (frequency: string, notice?: boolean): AmsterdamTesting.FakeRule => ({
  fraction: "Papier",
  route: "ROLCONTAIN",
  interval: "4",
  frequency,
  days: "vrijdag",
  putOut: "Donderdag vanaf 21.00 tot vrijdag 07.00 uur",
  ...(notice === true
    ? { notice: "Op 25 en 26 december en 1 januari legen we geen rolcontainers.", noticeFrom: "2026-12-16T00:00:00", noticeUntil: "2027-01-01T00:00:00" }
    : {})
})

/** Residual waste every Tuesday, so the home has a calendar beside its paper. */
const rest: AmsterdamTesting.FakeRule = {
  fraction: "Rest",
  route: "ROLCONTAIN",
  interval: "1",
  frequency: "",
  days: "dinsdag",
  putOut: "Maandag vanaf 21.00 tot dinsdag 07.00 uur"
}

/** Route n at `0009ZZ n`; route 1 again at `0009ZZ 5` with the rolcontainer notice for 25 and 26 December and 1 January. */
const table = Amsterdam.layerTest({
  ...Object.fromEntries(ROUTES.map((text, i) => [`0009ZZ:${i + 1}::`, {
    street: "Teststraat",
    city: "Testdorp",
    bagId: `000000000000010${i + 1}`,
    rules: [rest, paper(text)]
  }])),
  "0009ZZ:5::": { street: "Teststraat", city: "Testdorp", bagId: "0000000000000105", rules: [rest, paper(ROUTES[0], true)] }
})

interface Pick { readonly date: string; readonly type: string }
interface Unresolved { readonly type: string; readonly reason: string }

/** An MCP client over a fresh server: what each tool that answers with pickups says about paper at a home, now. */
const tools = (store: Layer.Layer<KeyValueStore.KeyValueStore>) =>
  Effect.gen(function*() {
    const client = yield* connect(yield* serve({ calendar: calendarWith({ amsterdam: table, store }) }), { token: OWNER_TOKEN })
    const listed = yield* client.listTools()
    return (house: number, onDate: string) =>
      Effect.gen(function*() {
        const call = (name: string, args: Record<string, unknown> = {}) =>
          Effect.map(
            client.callTool({ tool: listed.find((t) => t.name === name)!, arguments: { postcode: "0009ZZ", house_number: house, ...args } }),
            (r) => r.structuredContent as Record<string, unknown>
          )
        const of = (type: string) => (list: unknown) => ((list ?? []) as ReadonlyArray<Pick>).filter((p) => p.type === type).map((p) => p.date)
        const papers = of("PAPER")
        const unresolved = (answer: Record<string, unknown>) =>
          ((answer["unresolved_schedules"] ?? []) as ReadonlyArray<Unresolved>).map((u) => `${u.type}:${u.reason}`)
        const upcoming = yield* call("get_upcoming_pickups", { days: 14 })
        const onDay = yield* call("get_pickups_on_date", { date: onDate })
        const next = yield* call("get_next_pickup", { type: "PAPER" })
        const calendar = yield* call("get_pickup_calendar", { months: 1 })
        const bins = yield* call("get_bins_to_put_out")
        return {
          grey: of("GREY")(upcoming["pickups"]).length,
          upcoming: { paper: papers(upcoming["pickups"]), unresolved: unresolved(upcoming) },
          onDate: { paper: papers(onDay["pickups"]), unresolved: unresolved(onDay) },
          next: { paper: [(next["next"] as Pick | null)?.date ?? null], unresolved: unresolved(next) },
          calendar: {
            paper: ((calendar["months"] ?? []) as ReadonlyArray<{ readonly pickups: ReadonlyArray<Pick> }>).flatMap((m) => papers(m.pickups)),
            unresolved: unresolved(calendar)
          },
          bins: { paper: [...papers(bins["put_out_tonight"]), ...papers(bins["collected_today"])], unresolved: unresolved(bins) }
        }
      })
  })

const UNDATED = { paper: [], unresolved: ["PAPER:rule_not_understood"] }

describe("Amsterdam's paper lists for 2027, before and after New Year", () => {
  it.effect("on 24 and 31 December every tool says Kliko cannot date paper, and gives no paper day, on each route", () =>
    Effect.gen(function*() {
      for (const [now, onDate] of [["2026-12-24T11:00:00Z", "2026-12-25"], ["2026-12-31T11:00:00Z", "2027-01-01"]] as const) {
        yield* at(now)
        const ask = yield* tools(KeyValueStore.layerMemory)
        for (const house of [1, 2, 3, 4]) {
          const seen = yield* ask(house, onDate)
          assert.isAbove(seen.grey, 0, "the home's other bins are still dated")
          assert.deepStrictEqual(
            { ...seen, grey: undefined },
            { grey: undefined, upcoming: UNDATED, onDate: UNDATED, next: { paper: [null], unresolved: UNDATED.unresolved }, calendar: UNDATED, bins: UNDATED },
            `route ${house} on ${now}`
          )
        }
      }
    }).pipe(Effect.scoped), 300_000)

  it.effect("from 1 January each route has exactly its listed days, and nothing left undated", () =>
    Effect.gen(function*() {
      yield* at("2027-01-01T11:00:00Z")
      const ask = yield* tools(KeyValueStore.layerMemory)
      const expected = [
        { upcoming: ["2027-01-01"], onDate: [], next: ["2027-01-01"], calendar: ["2027-01-01", "2027-01-29"], bins: ["2027-01-01"] },
        { upcoming: ["2027-01-08"], onDate: ["2027-01-08"], next: ["2027-01-08"], calendar: ["2027-01-08"], bins: [] },
        { upcoming: ["2027-01-15"], onDate: [], next: ["2027-01-15"], calendar: ["2027-01-15"], bins: [] },
        { upcoming: [], onDate: [], next: ["2027-01-22"], calendar: ["2027-01-22"], bins: [] }
      ]
      for (const [i, want] of expected.entries()) {
        const seen = yield* ask(i + 1, "2027-01-08")
        assert.deepStrictEqual(
          {
            upcoming: seen.upcoming.paper,
            onDate: seen.onDate.paper,
            next: seen.next.paper,
            calendar: seen.calendar.paper,
            bins: seen.bins.paper,
            unresolved: [...seen.upcoming.unresolved, ...seen.onDate.unresolved, ...seen.next.unresolved, ...seen.calendar.unresolved, ...seen.bins.unresolved]
          },
          { ...want, unresolved: [] },
          `route ${i + 1}`
        )
      }
    }).pipe(Effect.scoped), 300_000)

  it.effect("a window cached late on 31 December is not served after midnight: 1 January's paper is shown", () =>
    Effect.gen(function*() {
      const store = Layer.succeedContext(yield* Layer.build(KeyValueStore.layerMemory))
      yield* at("2026-12-31T22:30:00Z") // 23:30 on 31 December in Amsterdam
      assert.deepStrictEqual((yield* (yield* tools(store))(1, "2027-01-01")).upcoming, UNDATED)
      yield* at("2026-12-31T23:30:00Z") // 00:30 on 1 January
      assert.deepStrictEqual((yield* (yield* tools(store))(1, "2027-01-01")).upcoming, { paper: ["2027-01-01"], unresolved: [] })
    }).pipe(Effect.scoped), 300_000)

  it.effect("with the rolcontainer notice for 25 and 26 December and 1 January, route 1's first day is 29 January", () =>
    Effect.gen(function*() {
      yield* at("2027-01-01T11:00:00Z")
      const seen = yield* (yield* tools(KeyValueStore.layerMemory))(5, "2027-01-01")
      assert.deepStrictEqual(seen.next, { paper: ["2027-01-29"], unresolved: [] })
      assert.deepStrictEqual(seen.bins, { paper: [], unresolved: [] })
    }).pipe(Effect.scoped), 300_000)
})
