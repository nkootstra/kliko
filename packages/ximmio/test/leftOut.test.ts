/**
 * Oudewater's bins in 2027 (`leftOut` in `Tenant.ts`): a type among GREY, GREEN and PACKAGES that a home's 2027
 * calendar lacks, while it has days of another bin, comes back as a collection without further days, beside the days
 * Ximmio does list. Through the real collector over the in-memory Ximmio; the `Calendar` and the MCP tools are tested
 * in `apps/mcp/test/oudewater.test.ts`.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Calendar, Collector, Municipality, PickupType, PlainDate, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import { TestClock } from "effect/testing"
import * as DateTime from "effect/DateTime"
import { collectorsFor, Tenant, Testing, Ximmio } from "../src/index.ts"

const woerdenoudewater = Tenant.tenants.find((t) => t.id === "woerdenoudewater")!
const oudewater = Municipality.make("0589", "Oudewater")
const woerden = Municipality.make("0632", "Woerden")

type Calendar = ReadonlyArray<Testing.FakeSchedule>

/** Cyclus's last 2026 days as the report found them, and paper through 2027. */
const CYCLUS_2026: Calendar = [
  { code: 1, text: "GREEN", dates: ["2026-12-04", "2026-12-18"] },
  { code: 10, text: "PACKAGES", dates: ["2026-12-14", "2026-12-28"] },
  { code: 0, text: "GREY", dates: ["2026-12-17", "2026-12-31"] }
]
const PAPER: Calendar = [{ code: 2, text: "PAPER", dates: ["2026-12-09", "2027-01-13", "2027-02-10", "2027-12-08"] }]
const FULL_2027: Calendar = [
  { code: 0, text: "GREY", dates: ["2027-01-12", "2027-01-26"] },
  { code: 1, text: "GREEN", dates: ["2027-01-05", "2027-01-19"] },
  { code: 10, text: "PACKAGES", dates: ["2027-01-06", "2027-01-20"] }
]

/** One home at `0000ZZ 1`, at a tenant's host and company code, and the bodies of the calendar requests it got. */
const ask = (
  calendar: Calendar,
  query: { readonly from: string; readonly to: string; readonly municipality?: Municipality.Municipality },
  tenant: Tenant.Tenant = woerdenoudewater
) =>
  Effect.gen(function*() {
    const bodies: Array<{ readonly startDate: string; readonly endDate: string }> = []
    const respond = Testing.respond([{
      host: tenant.host,
      companyCode: tenant.companyCode,
      addresses: [{ uniqueId: "1000000001", postCode: "0000ZZ", houseNumber: "1", street: "Teststraat", city: "Testdorp" }],
      calendars: { "1000000001": calendar }
    }])
    const client = HttpClient.make((request, url) => {
      if (request.body._tag === "Uint8Array") bodies.push(JSON.parse(new TextDecoder().decode(request.body.body)))
      return respond(request, url)
    })
    const layer = Ximmio.layerWith({}).pipe(
      Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
      Layer.provide(CoreTesting.layerRegister({}))
    )
    const [collector] = yield* Effect.provide(collectorsFor([tenant]), layer)
    const got = yield* Effect.provide(
      collector.schedules({
        addressId: Address.AddressId.make("1000000001"),
        from: PlainDate.PlainDate.make(query.from),
        to: PlainDate.PlainDate.make(query.to),
        ...(query.municipality === undefined ? {} : { municipality: query.municipality })
      }),
      layer
    )
    return { got, bodies }
  })

const said = (got: ReadonlyArray<{ readonly type: PickupType.PickupType; readonly unresolved?: string; readonly dates: ReadonlyArray<PlainDate.PlainDate> }>) =>
  Arr.map(Arr.filter(got, (s) => s.unresolved !== undefined), (s) => `${PickupType.key(s.type)}:${s.unresolved}:${s.dates.length}`)

const dated = (got: ReadonlyArray<{ readonly type: PickupType.PickupType; readonly unresolved?: string; readonly dates: ReadonlyArray<string> }>) =>
  Arr.map(Arr.filter(got, (s) => s.unresolved === undefined), (s) => `${PickupType.key(s.type)}:${s.dates.join(",")}`)

const DECEMBER = { from: "2026-11-01", to: "2027-12-25", municipality: oudewater }
const JANUARY = { from: "2026-11-01", to: "2028-01-05", municipality: oudewater }

describe("Oudewater's bins left out of Ximmio's 2027 calendar", () => {
  it.effect("names each listed type the 2027 calendar lacks, beside the days it lists", () =>
    Effect.gen(function*() {
      const { got } = yield* ask([...CYCLUS_2026, ...PAPER], DECEMBER)
      assert.deepStrictEqual(said(got), ["GREY:no_further_days:0", "GREEN:no_further_days:0", "PACKAGES:no_further_days:0"])
      assert.deepStrictEqual(dated(got), [
        "GREEN:2026-12-04,2026-12-18",
        "PACKAGES:2026-12-14,2026-12-28",
        "GREY:2026-12-17,2026-12-31",
        "PAPER:2026-12-09,2027-01-13,2027-02-10,2027-12-08"
      ])
    }))

  it.effect("names only the types it lacks: PACKAGES dated in 2027 is not named", () =>
    Effect.gen(function*() {
      const { got } = yield* ask([...CYCLUS_2026, ...PAPER, { code: 10, text: "PACKAGES", dates: ["2027-01-11"] }], DECEMBER)
      assert.deepStrictEqual(said(got), ["GREY:no_further_days:0", "GREEN:no_further_days:0"])
    }))

  it.effect("still names them once Ximmio has dropped 2026, and for a home that never had a grey bin", () =>
    Effect.gen(function*() {
      const { got } = yield* ask(PAPER.map((s) => ({ ...s, dates: s.dates.filter((d) => d >= "2027") })), JANUARY)
      assert.deepStrictEqual(said(got), ["GREY:no_further_days:0", "GREEN:no_further_days:0", "PACKAGES:no_further_days:0"])
    }))

  it.effect("judges the whole year: a question for one week of 2027 without a grey day there names nothing", () =>
    Effect.gen(function*() {
      const { got, bodies } = yield* ask([...PAPER, ...FULL_2027], { from: "2027-01-11", to: "2027-01-17", municipality: oudewater })
      assert.deepStrictEqual(said(got), [])
      // Only the week's own days are returned, though the whole year was asked.
      assert.deepStrictEqual(dated(got), ["PAPER:2027-01-13", "GREY:2027-01-12"])
      assert.deepStrictEqual(bodies.map((b) => [b.startDate, b.endDate]), [["2027-01-01", "2027-12-31"]])
    }))

  it.effect("a combined residual and packaging bin holds GREY and PACKAGES", () =>
    Effect.gen(function*() {
      const { got } = yield* ask([...PAPER, { code: 36, text: "BULKYRESTWASTE", dates: ["2027-01-12"] }], DECEMBER)
      assert.deepStrictEqual(said(got), ["GREEN:no_further_days:0"])
    }))

  it.effect("PMD bags hold PACKAGES", () =>
    Effect.gen(function*() {
      const { got } = yield* ask([...PAPER, ...FULL_2027.filter((s) => s.text !== "PACKAGES"), { code: 56, text: "PACKAGESBAG", dates: ["2027-01-06"] }], DECEMBER)
      assert.deepStrictEqual(said(got), [])
    }))

  it.effect.each([
    ["the home's 2027 has every type", [...CYCLUS_2026, ...PAPER, ...FULL_2027], DECEMBER, woerdenoudewater],
    ["2027 has no day at all yet", CYCLUS_2026, DECEMBER, woerdenoudewater],
    ["2027 has only a Christmas-tree round", [...CYCLUS_2026, { code: 6, text: "TREE", dates: ["2027-01-09"] }], DECEMBER, woerdenoudewater],
    ["the home is in Woerden", [...CYCLUS_2026, ...PAPER], { ...DECEMBER, municipality: woerden }, woerdenoudewater],
    ["the municipality is not known", [...CYCLUS_2026, ...PAPER], { from: DECEMBER.from, to: DECEMBER.to }, woerdenoudewater],
    ["the question ends in 2026", [...CYCLUS_2026, ...PAPER], { from: "2026-11-01", to: "2026-12-31", municipality: oudewater }, woerdenoudewater],
    ["the question starts in 2028", PAPER, { from: "2028-01-01", to: "2028-01-31", municipality: oudewater }, woerdenoudewater],
    ["the tenant has no such rule", [...CYCLUS_2026, ...PAPER], DECEMBER, Tenant.tenants[0]]
  ] as const)("names nothing when %s", ([, calendar, query, tenant]) =>
    Effect.gen(function*() {
      assert.deepStrictEqual(said((yield* ask(calendar, query, tenant)).got), [])
    }))

  it.effect("asks Ximmio for exactly the question's days everywhere the rule does not apply", () =>
    Effect.gen(function*() {
      const { bodies } = yield* ask([...CYCLUS_2026, ...PAPER], { from: "2027-01-11", to: "2027-01-17", municipality: woerden })
      assert.deepStrictEqual(bodies.map((b) => [b.startDate, b.endDate]), [["2027-01-11", "2027-01-17"]])
    }))
})

describe("through the Calendar without a cache, as the live test asks", () => {
  it.effect("names them in Oudewater from the year ahead alone, and not in Woerden", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2027-01-10T10:00:00Z")))
      const home = (uniqueId: string, postCode: string) => ({ uniqueId, postCode, houseNumber: "1", street: "Teststraat", city: "Testdorp" })
      const sdk = Ximmio.layerTest({
        host: woerdenoudewater.host,
        companyCode: woerdenoudewater.companyCode,
        addresses: [home("1000000001", "0050ZZ"), home("1000000002", "0051ZZ")],
        calendars: { "1000000001": [...CYCLUS_2026, ...PAPER], "1000000002": [...CYCLUS_2026, ...PAPER] }
      })
      const unresolved = (postCode: string) =>
        Effect.gen(function*() {
          const calendar = yield* Calendar.Calendar
          const at = yield* calendar.resolve({ postCode, houseNumber: "1" })
          return Arr.map(yield* calendar.unresolved(at), (u) => `${PickupType.key(u.type)}:${u.reason}`)
        }).pipe(Effect.provide(Calendar.layer(collectorsFor([woerdenoudewater])).pipe(
          Layer.provide(sdk),
          Layer.provide(ResponseCache.layerNone),
          Layer.provide(CoreTesting.layerLocator({ "0050ZZ": [oudewater], "0051ZZ": [woerden] }))
        )))
      assert.deepStrictEqual(yield* unresolved("0050ZZ"), ["GREY:no_further_days", "GREEN:no_further_days", "PACKAGES:no_further_days"])
      assert.deepStrictEqual(yield* unresolved("0051ZZ"), [])
    }))
})

describe("the leftOut registry", () => {
  it("is part of the tenant's cache version: windows stored without it are never read with it", () => {
    const { leftOut: _, ...without } = woerdenoudewater
    assert.notStrictEqual(Collector.cacheVersion(3, Tenant.Tenant, woerdenoudewater), Collector.cacheVersion(3, Tenant.Tenant, without))
  })

  it("lists only municipalities the tenant serves", () => {
    for (const tenant of Tenant.tenants) {
      for (const rule of tenant.leftOut ?? []) {
        assert.isTrue(tenant.served.some((m) => m.code === rule.municipality.code), `${tenant.id} serves ${rule.municipality.code}`)
      }
    }
  })
})
