/**
 * Oudewater's bins in 2027 (`leftOut` in `@kliko/ximmio`'s `Tenant.ts`; the owner's decision of 24 December 2026, for Oudewater only). Woerden takes
 * over GFT, PMD and residual waste in Oudewater from 1 January 2027, but for about a third of sampled Oudewater homes
 * Ximmio's 2027 calendar has paper and no GREEN or GREY (some no PACKAGES either). Such a home is told each missing
 * type is a collection without further days (`no_further_days`): "check with the collector", never silence. A home
 * whose 2027 calendar has the type, a Woerden home on the same tenant and a home at another tenant are answered as
 * before. Asked over HTTP through the real SDK layers and the sealed cache, with the clock either side of New Year.
 */
import { assert, describe, it } from "@effect/vitest"
import { Testing as CoreTesting } from "@kliko/core"
import { Retry, Tenant, Testing as XimmioTesting, Ximmio } from "@kliko/ximmio"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientError from "effect/http/HttpClientError"
import * as Layer from "effect/Layer"
import * as KeyValueStore from "effect/persistence/KeyValueStore"
import { TestClock } from "effect/testing"
import { calendarWith, connect, OWNER_TOKEN, serve } from "./harness.ts"

const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))

const tenant = Tenant.tenants.find((t) => t.id === "woerdenoudewater")!

const every = (start: string, step: number, end: string): ReadonlyArray<string> => {
  const out: Array<string> = []
  for (let d = new Date(`${start}T00:00:00Z`); d.toISOString().slice(0, 10) <= end; d.setUTCDate(d.getUTCDate() + step)) {
    out.push(d.toISOString().slice(0, 10))
  }
  return out
}

/** The last 2026 days the stopped homes share (Cyclus's schedule as Ximmio carries it), and paper through 2027. */
const CYCLUS_2026 = [
  { code: 1, text: "GREEN", dates: every("2026-11-06", 14, "2026-12-18") },
  { code: 10, text: "PACKAGES", dates: every("2026-11-16", 14, "2026-12-28") },
  { code: 0, text: "GREY", dates: every("2026-11-05", 14, "2026-12-31") }
]
const PAPER = [{ code: 2, text: "PAPER", dates: every("2026-11-11", 28, "2027-12-31") }]
const GREY_2027 = { code: 0, text: "GREY", dates: every("2027-01-12", 14, "2027-12-31") }
const WOERDEN_2027 = [
  GREY_2027,
  { code: 1, text: "GREEN", dates: every("2027-01-05", 14, "2027-12-31") },
  { code: 10, text: "PACKAGES", dates: every("2027-01-06", 14, "2027-12-31") }
]

/** Ximmio as the test sets it: the tenant's calendars by address id, and whether it is down. */
const upstream = {
  down: false,
  refused: 0,
  calendars: {} as Record<string, ReadonlyArray<XimmioTesting.FakeSchedule>>
}

const reset = () => {
  upstream.down = false
  upstream.refused = 0
  upstream.calendars = {
    "5890000001": [...CYCLUS_2026, ...PAPER], // Oudewater, left out
    "5890000002": [...CYCLUS_2026, ...PAPER, ...WOERDEN_2027], // Oudewater, every bin in 2027
    "5890000003": PAPER, // Oudewater, shared containers: paper only, never a grey bin
    "6320000001": [...CYCLUS_2026, ...PAPER] // Woerden, the same shape
  }
}

const address = (uniqueId: string, postCode: string, houseNumber: string) => ({
  uniqueId,
  postCode,
  houseNumber,
  street: "Teststraat",
  city: "Testdorp"
})

const ximmio = Ximmio.layerWith({}).pipe(
  Layer.provide(Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request, url) =>
      upstream.down
        ? Effect.andThen(Effect.sync(() => upstream.refused++), Effect.fail(new HttpClientError.HttpClientError({ reason: new HttpClientError.TransportError({ request, description: "down" }) })))
        : XimmioTesting.respond([XimmioTesting.defaultData, {
          host: tenant.host,
          companyCode: tenant.companyCode,
          addresses: [
            address("5890000001", "0050ZZ", "1"),
            address("5890000002", "0050ZZ", "2"),
            address("5890000003", "0050ZZ", "3"),
            address("6320000001", "0051ZZ", "1")
          ],
          calendars: upstream.calendars
        }])(request, url)
    )
  )),
  Layer.provide(CoreTesting.layerRegister({})),
  Layer.provide(Retry.layer(Retry.noRetries))
)

interface Answer {
  readonly error: boolean
  readonly pickups: ReadonlyArray<string>
  readonly unresolved: ReadonlyArray<string>
  readonly messages: ReadonlyArray<string>
}

/** An MCP client over HTTP and the given store, as a function that asks every tool about an address. */
const client = (store: Layer.Layer<KeyValueStore.KeyValueStore>) =>
  Effect.gen(function*() {
    const mcp = yield* connect(yield* serve({ calendar: calendarWith({ store, ximmio }) }), { token: OWNER_TOKEN })
    const tools = yield* mcp.listTools()
    return (where: Record<string, unknown>) =>
      Effect.gen(function*() {
        const call = (name: string, args: Record<string, unknown>) =>
          Effect.map(mcp.callTool({ tool: tools.find((t) => t.name === name)!, arguments: { ...where, ...args } }), (r): Answer => {
            const content = (r.structuredContent ?? {}) as Record<string, unknown>
            const unresolved = (content["unresolved_schedules"] ?? []) as ReadonlyArray<
              { readonly type: string; readonly reason: string; readonly dutch_name: string | null; readonly message: string }
            >
            const months = (content["months"] ?? []) as ReadonlyArray<{ readonly pickups: ReadonlyArray<{ readonly date: string; readonly type: string }> }>
            const flat = (content["pickups"] ?? months.flatMap((m) => m.pickups)) as ReadonlyArray<{ readonly date: string; readonly type: string }>
            return {
              error: r.isError ?? false,
              pickups: flat.map((p) => `${p.date} ${p.type}`),
              unresolved: unresolved.map((u) => `${u.type}:${u.reason}:${u.dutch_name}`),
              messages: unresolved.map((u) => u.message)
            }
          })
        return {
          week: yield* call("get_upcoming_pickups", { days: 7 }),
          upcoming: yield* call("get_upcoming_pickups", { days: 30 }),
          next: yield* call("get_next_pickup", {}),
          calendar: yield* call("get_pickup_calendar", { months: 3 }),
          putOut: yield* call("get_bins_to_put_out", {})
        }
      })
  })

type Seen = Effect.Success<ReturnType<Effect.Success<ReturnType<typeof client>>>>

/** What every tool says the home's calendar leaves out: the same in all of them. */
const leftOut = (seen: Seen) => {
  const all = [seen.week, seen.upcoming, seen.next, seen.calendar, seen.putOut]
  assert.deepStrictEqual(all.map((a) => a.error), all.map(() => false))
  assert.deepStrictEqual(all.map((a) => a.unresolved), all.map(() => seen.upcoming.unresolved), "every tool says the same")
  return seen.upcoming.unresolved
}

const ALL_THREE = ["GREY:no_further_days:restafval", "GREEN:no_further_days:gft", "PACKAGES:no_further_days:verpakkingen"]
const OUDEWATER_LEFT_OUT = { postcode: "0050ZZ", house_number: 1 }
const OUDEWATER_COMPLETE = { postcode: "0050ZZ", house_number: 2 }
const OUDEWATER_SHARED = { postcode: "0050ZZ", house_number: 3 }
const WOERDEN = { postcode: "0051ZZ", house_number: 1 }
const TWENTE_WITHOUT_GREY = { postcode: "0000ZZ", house_number: 2, house_letter: "A", addition: "1" }

describe("Oudewater's bins left out of Ximmio's 2027 calendar", () => {
  it.effect("are named on 24 December, also for a question that ends in 2026, and the days listed stay", () =>
    Effect.gen(function*() {
      reset()
      yield* at("2026-12-24T09:00:00Z")
      const seen = yield* (yield* client(KeyValueStore.layerMemory))(OUDEWATER_LEFT_OUT)
      assert.deepStrictEqual(leftOut(seen), ALL_THREE)
      // A week of December: the last grey day is still shown, with the notice beside it.
      assert.deepStrictEqual(seen.week.pickups, ["2026-12-28 PACKAGES", "2026-12-31 GREY"])
      assert.include(seen.upcoming.pickups, "2027-01-06 PAPER")
      const [message] = seen.upcoming.messages
      assert.include(message, "check with the collector or the municipality")
      assert.include(message, "never say it is no longer collected")
      assert.include(message, "if it lists any")
    }).pipe(Effect.scoped), 30_000)

  it.effect("stay named across New Year from one store: refetched fresh in January, and stale in an outage", () =>
    Effect.gen(function*() {
      reset()
      const ask = yield* client(Layer.succeedContext(yield* Layer.build(KeyValueStore.layerMemory)))
      yield* at("2026-12-31T22:59:00Z") // 23:59 on 31 December in Amsterdam
      assert.deepStrictEqual(leftOut(yield* ask(OUDEWATER_LEFT_OUT)), ALL_THREE)
      yield* at("2026-12-31T23:01:00Z") // 00:01 on 1 January: last year's window is never fresh
      // Ximmio dropped 2026 overnight: the rule needs only 2027.
      upstream.calendars = { ...upstream.calendars, "5890000001": PAPER.map((s) => ({ ...s, dates: s.dates.filter((d) => d >= "2027") })) }
      const january = yield* ask(OUDEWATER_LEFT_OUT)
      assert.deepStrictEqual(leftOut(january), ALL_THREE)
      assert.notInclude(january.upcoming.pickups.join(), "GREY")
      yield* at("2027-01-01T12:30:00Z") // past the window's twelve fresh hours, with Ximmio down
      upstream.down = true
      const stale = yield* ask(OUDEWATER_LEFT_OUT)
      assert.deepStrictEqual(leftOut(stale), ALL_THREE)
      // Ximmio was asked and refused: the answer is the window stored at 00:01, served stale.
      assert.isAbove(upstream.refused, 0)
    }).pipe(Effect.scoped), 30_000)

  it.effect("stay named when the window stored in December is served stale on 1 January", () =>
    Effect.gen(function*() {
      reset()
      const ask = yield* client(Layer.succeedContext(yield* Layer.build(KeyValueStore.layerMemory)))
      yield* at("2026-12-31T22:59:00Z")
      assert.deepStrictEqual(leftOut(yield* ask(OUDEWATER_LEFT_OUT)), ALL_THREE)
      yield* at("2026-12-31T23:01:00Z")
      upstream.down = true
      const stale = yield* ask(OUDEWATER_LEFT_OUT)
      assert.deepStrictEqual(leftOut(stale), ALL_THREE)
      assert.isAbove(upstream.refused, 0)
    }).pipe(Effect.scoped), 30_000)

  it.effect("go away for a home by themselves once Ximmio dates the type", () =>
    Effect.gen(function*() {
      reset()
      const ask = yield* client(Layer.succeedContext(yield* Layer.build(KeyValueStore.layerMemory)))
      yield* at("2027-01-04T09:00:00Z")
      assert.deepStrictEqual(leftOut(yield* ask(OUDEWATER_LEFT_OUT)), ALL_THREE)
      upstream.calendars = { ...upstream.calendars, "5890000001": [...CYCLUS_2026, ...PAPER, GREY_2027] }
      yield* at("2027-01-04T21:01:00Z") // once the window is no longer fresh
      const later = yield* ask(OUDEWATER_LEFT_OUT)
      assert.deepStrictEqual(leftOut(later), ["GREEN:no_further_days:gft", "PACKAGES:no_further_days:verpakkingen"])
      assert.include(later.upcoming.pickups, "2027-01-12 GREY")
    }).pipe(Effect.scoped), 30_000)

  it.effect("are named for a home on shared containers too, which never had a grey bin", () =>
    Effect.gen(function*() {
      reset()
      yield* at("2027-01-10T10:00:00Z")
      assert.deepStrictEqual(leftOut(yield* (yield* client(KeyValueStore.layerMemory))(OUDEWATER_SHARED)), ALL_THREE)
    }).pipe(Effect.scoped), 30_000)

  it.effect.each([
    ["an Oudewater home whose 2027 calendar has every bin", OUDEWATER_COMPLETE],
    ["a Woerden home on the same tenant with the same calendar", WOERDEN],
    ["a home at another tenant whose calendar lacks GREY", TWENTE_WITHOUT_GREY]
  ] as const)("leave %s as before, on both sides of New Year", ([, where]) =>
    Effect.gen(function*() {
      reset()
      const ask = yield* client(Layer.succeedContext(yield* Layer.build(KeyValueStore.layerMemory)))
      yield* at("2026-12-24T09:00:00Z")
      const december = yield* ask(where)
      assert.deepStrictEqual(leftOut(december), [])
      assert.isAbove(december.upcoming.pickups.length, 0)
      yield* at("2027-01-10T10:00:00Z")
      assert.deepStrictEqual(leftOut(yield* ask(where)), [])
    }).pipe(Effect.scoped), 30_000)
})
