/**
 * Ximmio tenants that start on 1 January (Area in Borger-Odoorn, ACV in Wijk bij Duurstede), asked over MCP with a
 * cache warmed on 27 December. Each lists a December day that is never shown; the days before the first are a gap,
 * and the tenant answers from midnight in Amsterdam. Uses the fake postcodes 0184ZZ and 0185ZZ.
 */
import { Testing } from "@kliko/core"
import { Tenant, Testing as XimmioTesting, Ximmio } from "@kliko/ximmio"
import { assert, describe, it } from "@effect/vitest"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as KeyValueStore from "effect/persistence/KeyValueStore"
import { TestClock } from "effect/testing"
import { calendarWith, connect, OWNER_TOKEN, register, serve } from "./harness.ts"

const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))
const tenant = (id: string) => Tenant.tenants.find((t) => t.id === id)!
const served = (id: string, code: string) => tenant(id).served.find((m) => m.code === code)!

const ximmio = Ximmio.layerTest(
  XimmioTesting.defaultData,
  {
    host: tenant("area").host,
    companyCode: tenant("area").companyCode,
    addresses: [{ uniqueId: "1840000001", postCode: "0184ZZ", houseNumber: "1", street: "Teststraat", city: "Testdorp" }],
    calendars: { "1840000001": [{ code: 0, text: "GREY", dates: ["2026-12-28", "2027-01-06", "2027-01-20"] }] }
  },
  {
    host: tenant("acv").host,
    companyCode: tenant("acv").companyCode,
    addresses: [{ uniqueId: "1850000001", postCode: "0185ZZ", houseNumber: "1", street: "Teststraat", city: "Testdorp" }],
    calendars: { "1850000001": [{ code: 0, text: "GREY", dates: ["2026-12-30", "2027-01-08", "2027-01-22"] }] }
  }
)

/** What a resident sees for the next 14 days and who collects, over `store`. */
const seen = (store: Layer.Layer<KeyValueStore.KeyValueStore>, address: Record<string, unknown>) =>
  Effect.gen(function*() {
    const calendar = calendarWith({
      store,
      ximmio,
      locator: Testing.layerLocator({
        ...register,
        "0184ZZ": [served("area", "1681")],
        "0185ZZ": [served("acv", "0352")]
      })
    })
    const client = yield* connect(yield* serve({ calendar }), { token: OWNER_TOKEN })
    const tools = yield* client.listTools()
    const call = (name: string, args: Record<string, unknown>) =>
      Effect.map(client.callTool({ tool: tools.find((t) => t.name === name)!, arguments: args }), (r) => ({
        error: r.isError ?? false,
        content: r.structuredContent as Record<string, unknown> | undefined
      }))
    const upcoming = yield* call("get_upcoming_pickups", { ...address, days: 14 })
    const lookup = yield* call("lookup_address", address)
    return {
      error: upcoming.error,
      pickups: (upcoming.content?.["pickups"] as ReadonlyArray<{ readonly date: string }> | undefined)?.map((p) => p.date),
      notCovered: (upcoming.content?.["not_covered"] as ReadonlyArray<{ readonly from: string; readonly to: string }> | undefined)
        ?.map((g) => `${g.from}..${g.to}`),
      collector: (lookup.content?.["address"] as { readonly collector?: string | null } | undefined)?.collector
    }
  })

describe("Ximmio tenants that start on 1 January, with a cache warmed on 27 December", () => {
  it.effect.each([
    ["Area in Borger-Odoorn", { postcode: "0184ZZ", house_number: 1 }, null, "Area Reiniging", ["2027-01-06", "2027-01-20"]],
    ["ACV in Wijk bij Duurstede", { postcode: "0185ZZ", house_number: 1 }, "PreZero", "ACV", ["2027-01-08", "2027-01-22"]]
  ] as const)("%s: never its December day, the tenant from midnight in Amsterdam, warm answers as cold", ([, address, before, starts, days]) =>
    Effect.gen(function*() {
      const store = Layer.succeedContext(yield* Layer.build(KeyValueStore.layerMemory))
      yield* at("2026-12-27T10:00:00Z")
      const december = yield* seen(store, address)
      assert.deepStrictEqual(december, { error: false, pickups: [days[0]], notCovered: ["2026-12-27..2026-12-31"], collector: before })
      // 23:59 and 00:01 in Amsterdam (UTC+1), then a past day after the start.
      const expected: ReadonlyArray<readonly [string, Awaited<Effect.Success<ReturnType<typeof seen>>>]> = [
        ["2026-12-31T22:59:00Z", { error: false, pickups: [days[0]], notCovered: ["2026-12-31..2026-12-31"], collector: before }],
        ["2026-12-31T23:01:00Z", { error: false, pickups: [days[0]], notCovered: undefined, collector: starts }],
        ["2027-01-09T10:00:00Z", { error: false, pickups: [days[1]], notCovered: undefined, collector: starts }]
      ]
      for (const [time, answer] of expected) {
        yield* at(time)
        const warm = yield* seen(store, address)
        assert.deepStrictEqual(warm, answer, time)
        assert.deepStrictEqual(warm, yield* seen(KeyValueStore.layerMemory, address), `${time}: warm as cold`)
      }
    }).pipe(Effect.scoped))
})
