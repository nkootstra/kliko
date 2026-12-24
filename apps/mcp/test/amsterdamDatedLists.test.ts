/**
 * Amsterdam's four-weekly paper lists with their year (`Data 2027 : …`, from 24 December 2026), through the MCP
 * tools. A list says nothing about the bin's last days of 2026. Each row also carries Amsterdam's notice that no
 * rolcontainer is emptied on 25 December or 1 January, and Friday 25 December is the only listed weekday left in
 * 2026: with that notice nothing is unknown, and the list is dated already. Without it, or with a notice that leaves
 * a listed weekday of 2026 collected, paper is a collection Kliko cannot date until none is left; never 2027 days
 * with an empty end of December. Postcode 0009ZZ is Amsterdam in the harness register.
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

type Notice = { readonly notice?: string; readonly noticeFrom?: string; readonly noticeUntil?: string }

/** Amsterdam's rolcontainer notice on these rows, in both spellings it serves. */
const ROLCONTAINERS = (stop: boolean): Notice => ({
  notice: `Op 25 en 26 december en 1 januari legen we geen rolcontainers${stop ? ". " : ""}`,
  noticeFrom: "2026-12-16T00:00:00",
  noticeUntil: "2027-01-01T00:00:00"
})

/** The same sentence in a window that holds 26 December and 1 January, but not 25 December 2026. */
const LATER: Notice = { notice: "Op 25 en 26 december en 1 januari legen we geen rolcontainers.", noticeFrom: "2026-12-26T00:00:00", noticeUntil: "2027-12-25T00:00:00" }

const paper = (frequency: string, notice: Notice = {}): AmsterdamTesting.FakeRule => ({
  fraction: "Papier",
  route: "ROLCONTAIN",
  interval: "4",
  frequency,
  days: "vrijdag",
  putOut: "Donderdag vanaf 21.00 tot vrijdag 07.00 uur",
  ...notice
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

const home = (n: number, rules: ReadonlyArray<AmsterdamTesting.FakeRule>) =>
  [`0009ZZ:${n}::`, { street: "Teststraat", city: "Testdorp", bagId: `00000000000001${String(n).padStart(2, "0")}`, rules }] as const

/**
 * Route n with the notice at `0009ZZ n` (routes 1 and 3 with the full stop, 2 and 4 without); route 4 without a notice
 * at `0009ZZ 5`; route 4 with the notice that leaves 25 December collected at `0009ZZ 6`; residual waste only at `0009ZZ 7`.
 */
const table = Amsterdam.layerTest(Object.fromEntries([
  ...ROUTES.map((text, i) => home(i + 1, [rest, paper(text, ROLCONTAINERS(i % 2 === 0))])),
  home(5, [rest, paper(ROUTES[3])]),
  home(6, [rest, paper(ROUTES[3], LATER)]),
  home(7, [rest])
]))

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
          knownUntil: upcoming["calendar_known_until"],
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

/** Paper as the five tools give it, in one line per home. */
interface Said { readonly paper: ReadonlyArray<string | null>; readonly unresolved: ReadonlyArray<string> }
const paperOf = (seen: { readonly [K in "upcoming" | "onDate" | "next" | "calendar" | "bins"]: Said }) => ({
  upcoming: seen.upcoming.paper,
  onDate: seen.onDate.paper,
  next: seen.next.paper,
  calendar: seen.calendar.paper,
  bins: seen.bins.paper,
  unresolved: [...seen.upcoming.unresolved, ...seen.onDate.unresolved, ...seen.next.unresolved, ...seen.calendar.unresolved, ...seen.bins.unresolved]
})

/** With the notice, from 24 December on: route 1's 1 January is skipped, as the notice says. */
const NEXT = ["2027-01-29", "2027-01-08", "2027-01-15", "2027-01-22"]

describe("Amsterdam's paper lists for 2027, with the rolcontainer notice", () => {
  it.effect("on 24 December every tool gives each route its 2027 days, and nothing is unresolved", () =>
    Effect.gen(function*() {
      yield* at("2026-12-24T11:00:00Z")
      const ask = yield* tools(KeyValueStore.layerMemory)
      const plain = yield* ask(7, "2026-12-25")
      for (const [i, next] of NEXT.entries()) {
        const seen = yield* ask(i + 1, "2026-12-25")
        assert.deepStrictEqual(paperOf(seen), {
          upcoming: [],
          onDate: [],
          next: [next],
          calendar: i === 1 ? ["2027-01-08"] : i === 2 ? ["2027-01-15"] : i === 3 ? ["2027-01-22"] : [],
          bins: [],
          unresolved: []
        }, `route ${i + 1}`)
        // The calendar runs at least as far as the residual waste alone does: paper cuts nothing short.
        assert.isTrue(String(seen.knownUntil) >= String(plain.knownUntil), "the other bins' calendar is not cut")
        assert.isAbove(seen.grey, 0)
      }
    }).pipe(Effect.scoped), 300_000)

  it.effect("on 31 December route 1 gets no put-out advice for 1 January, and each route its next day", () =>
    Effect.gen(function*() {
      yield* at("2026-12-31T17:00:00Z") // 18:00, the evening before
      const ask = yield* tools(KeyValueStore.layerMemory)
      for (const [i, next] of NEXT.entries()) {
        const seen = paperOf(yield* ask(i + 1, "2027-01-01"))
        assert.deepStrictEqual({ next: seen.next, onDate: seen.onDate, bins: seen.bins, unresolved: seen.unresolved }, { next: [next], onDate: [], bins: [], unresolved: [] }, `route ${i + 1}`)
      }
    }).pipe(Effect.scoped), 300_000)

  it.effect("on 1 January nothing is collected on route 1, and each route has its next day", () =>
    Effect.gen(function*() {
      yield* at("2027-01-01T11:00:00Z")
      const ask = yield* tools(KeyValueStore.layerMemory)
      for (const [i, next] of NEXT.entries()) {
        const seen = paperOf(yield* ask(i + 1, "2027-01-08"))
        assert.deepStrictEqual({ next: seen.next, bins: seen.bins, unresolved: seen.unresolved }, { next: [next], bins: [], unresolved: [] }, `route ${i + 1}`)
      }
    }).pipe(Effect.scoped), 300_000)

  it.effect("a window cached late on 31 December answers after midnight as a fresh one", () =>
    Effect.gen(function*() {
      const store = Layer.succeedContext(yield* Layer.build(KeyValueStore.layerMemory))
      yield* at("2026-12-31T22:30:00Z") // 23:30 on 31 December in Amsterdam
      assert.deepStrictEqual((yield* (yield* tools(store))(1, "2027-01-01")).next, { paper: ["2027-01-29"], unresolved: [] })
      yield* at("2026-12-31T23:30:00Z") // 00:30 on 1 January
      const warm = yield* (yield* tools(store))(1, "2027-01-01")
      assert.deepStrictEqual(warm, yield* (yield* tools(KeyValueStore.layerMemory))(1, "2027-01-01"), "warm as cold")
    }).pipe(Effect.scoped), 300_000)
})

describe("Amsterdam's paper lists for 2027, where a day of 2026 is not known", () => {
  it.effect("without the notice, on 24 December every tool says Kliko cannot date paper, and gives no paper day", () =>
    Effect.gen(function*() {
      yield* at("2026-12-24T11:00:00Z")
      const seen = yield* (yield* tools(KeyValueStore.layerMemory))(5, "2026-12-25")
      assert.isAbove(seen.grey, 0, "the home's other bins are still dated")
      assert.deepStrictEqual(
        { upcoming: seen.upcoming, onDate: seen.onDate, next: seen.next, calendar: seen.calendar, bins: seen.bins },
        { upcoming: UNDATED, onDate: UNDATED, next: { paper: [null], unresolved: UNDATED.unresolved }, calendar: UNDATED, bins: UNDATED }
      )
    }).pipe(Effect.scoped), 300_000)

  it.effect("with a notice that leaves 25 December collected: undated through 25 December, dated from 26 December", () =>
    Effect.gen(function*() {
      const cases: ReadonlyArray<readonly [string, Said]> = [
        ["2026-12-24T11:00:00Z", { paper: [null], unresolved: UNDATED.unresolved }],
        ["2026-12-25T11:00:00Z", { paper: [null], unresolved: UNDATED.unresolved }],
        ["2026-12-26T11:00:00Z", { paper: ["2027-01-22"], unresolved: [] }]
      ]
      for (const [now, expected] of cases) {
        yield* at(now)
        assert.deepStrictEqual((yield* (yield* tools(KeyValueStore.layerMemory))(6, "2026-12-25")).next, expected, now)
      }
    }).pipe(Effect.scoped), 300_000)

  it.effect("a window cached late on 25 December stays undated after midnight until it is read again, never the other way", () =>
    Effect.gen(function*() {
      const store = Layer.succeedContext(yield* Layer.build(KeyValueStore.layerMemory))
      const next = () => Effect.map(Effect.flatMap(tools(store), (ask) => ask(6, "2026-12-26")), (seen) => seen.next)
      yield* at("2026-12-25T22:30:00Z") // 23:30 on 25 December in Amsterdam
      assert.deepStrictEqual(yield* next(), { paper: [null], unresolved: UNDATED.unresolved })
      yield* at("2026-12-25T23:30:00Z") // 00:30 on 26 December: the window read at 23:30 is still fresh
      assert.deepStrictEqual(yield* next(), { paper: [null], unresolved: UNDATED.unresolved })
      yield* at("2026-12-26T11:00:00Z") // 12:00: read again
      assert.deepStrictEqual(yield* next(), { paper: ["2027-01-22"], unresolved: [] })
    }).pipe(Effect.scoped), 300_000)
})
