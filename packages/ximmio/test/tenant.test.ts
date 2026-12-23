/**
 * The tenant registry: every tenant is asked on its own host with its own
 * company code, and no municipality or company code belongs to two tenants.
 */
import { assert, describe, it } from "@effect/vitest"
import { Calendar, Municipality, PickupType, PlainDate, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import { TestClock } from "effect/testing"
import { collectors, EMPTY_SCHEDULE_FRESH, Tenant, Testing, Ximmio } from "../src/index.ts"

const byId = (id: string) => {
  const found = Tenant.tenants.find((t) => t.id === id)
  if (found === undefined) return assert.fail(`no tenant ${id}`)
  return found
}

describe("the tenant registry", () => {
  it.effect("sends each address to its own tenant's host and company code", () =>
    Effect.gen(function*() {
      const twente = byId("twentemilieu")
      const avalex = byId("avalex")
      // The fake answers a tenant only on its own host with its own code, like the live API.
      const sdk = Ximmio.layerTest(
        Testing.defaultData,
        { ...Testing.defaultData, host: avalex.host, companyCode: avalex.companyCode,
          addresses: Testing.defaultData.addresses.map((a) => ({ ...a, postCode: "0001ZZ" })) }
      )
      const register = CoreTesting.layerLocator({ "0000ZZ": [twente.served[0]], "0001ZZ": [avalex.served[0]] })
      const ids = yield* Effect.gen(function*() {
        const calendar = yield* Calendar.Calendar
        const a = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })
        const b = yield* calendar.resolve({ postCode: "0001ZZ", houseNumber: 1 })
        return [a.collector.id, b.collector.id]
      }).pipe(
        Effect.provide(
          Calendar.layer(collectors).pipe(Layer.provide(sdk), Layer.provide(ResponseCache.layerNone), Layer.provide(register))
        )
      )
      assert.deepStrictEqual(ids, ["twentemilieu", "avalex"])
      assert.notStrictEqual(twente.host, avalex.host, "the two tenants live on different hosts")
    }))

  it.effect("builds a calendar over every tenant: no municipality is claimed twice", () =>
    Effect.gen(function*() {
      const exit = yield* Effect.exit(
        Effect.service(Calendar.Calendar).pipe(
          Effect.provide(
            Calendar.layer(collectors).pipe(
              Layer.provide(Ximmio.layerTest()),
              Layer.provide(ResponseCache.layerNone),
              Layer.provide(CoreTesting.layerLocator())
            )
          )
        )
      )
      assert.isTrue(Exit.isSuccess(exit))
    }))

  it.effect("gives every tenant its own company code", () =>
    Effect.sync(() => {
      const codes = Arr.map(Tenant.tenants, (t) => t.companyCode)
      assert.strictEqual(Arr.dedupe(codes).length, codes.length)
    }))

  it.effect("keeps Twente Milieu's id, so answers cached before tenants existed stay valid", () =>
    Effect.sync(() => {
      const twente = Tenant.tenants.find((t) => t.companyCode === "8d97bb56-5afd-4cbc-a651-b4f7314264b4")
      assert.strictEqual(twente?.id, "twentemilieu")
    }))

  it.effect("names Remondis until ACV starts in Utrechtse Heuvelrug, which Kliko cannot answer for yet", () =>
    Effect.gen(function*() {
      const refused = yield* Effect.gen(function*() {
        const calendar = yield* Calendar.Calendar
        return yield* Effect.flip(calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 }))
      }).pipe(
        Effect.provide(
          Calendar.layer(collectors).pipe(
            Layer.provide(Ximmio.layerTest()),
            Layer.provide(ResponseCache.layerNone),
            Layer.provide(CoreTesting.layerLocator({ "0000ZZ": [Municipality.make("1581", "Utrechtse Heuvelrug")] }))
          )
        )
      )
      if (refused._tag !== "NotCovered") return assert.fail(`expected NotCovered, got ${refused._tag}`)
      assert.strictEqual(refused.collector, "ACV")
      assert.deepStrictEqual(refused.starts, {
        firstDay: PlainDate.PlainDate.make("2027-01-01"),
        previous: { collector: "Remondis", website: "https://www.heuvelrug.nl/afvalapp-en-afvalkalender" }
      })
    }))

  it.effect("credits Avri and gives Avri's own put-out rule for its bins and bags, never for trees", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-14T12:00:00Z")))
      const avri = byId("avri")
      const sdk = Ximmio.layerTest(
        Testing.defaultData,
        { ...Testing.defaultData, host: avri.host, companyCode: avri.companyCode,
          addresses: Testing.defaultData.addresses.map((a) => ({ ...a, postCode: "0001ZZ" })) }
      )
      const register = CoreTesting.layerLocator({ "0000ZZ": [byId("twentemilieu").served[0]], "0001ZZ": [avri.served[0]] })
      const [avriAnswer, twenteAnswer] = yield* Effect.gen(function*() {
        const calendar = yield* Calendar.Calendar
        const ask = (postCode: string) =>
          Effect.gen(function*() {
            const at = yield* calendar.resolve({ postCode, houseNumber: 1 })
            const pickups = yield* calendar.pickups(at, {
              from: PlainDate.PlainDate.make("2026-12-14"),
              to: PlainDate.PlainDate.make("2027-01-31")
            })
            return { attribution: at.collector.attribution, pickups }
          })
        return [yield* ask("0001ZZ"), yield* ask("0000ZZ")] as const
      }).pipe(
        Effect.provide(
          Calendar.layer(collectors).pipe(Layer.provide(sdk), Layer.provide(ResponseCache.layerNone), Layer.provide(register))
        )
      )
      assert.include(avriAnswer.attribution ?? "", "Avri")
      // The owner's decision of 14 December 2026: the credit names Avri's website too, which a Ximmio answer otherwise does not.
      assert.include(avriAnswer.attribution ?? "", "avri.nl")
      const rules = Arr.dedupe(Arr.map(avriAnswer.pickups, (p) => `${PickupType.key(p.type)}:${p.putOut?.earliest ?? "none"}`))
      assert.deepStrictEqual(Arr.sort(rules, Order.String), [
        "GREEN:18:00",
        "GREY:18:00",
        "PACKAGES:18:00",
        "PAPER:18:00",
        "TREE:none"
      ])
      const rule = Arr.findFirst(avriAnswer.pickups, (p) => p.putOut !== undefined)
      assert.include(Option.getOrUndefined(rule)?.putOut?.instruction ?? "", "vanaf 18.00 uur")
      // Tenants whose terms ask nothing keep answering without a credit or a put-out rule.
      assert.isUndefined(twenteAnswer.attribution)
      assert.isTrue(Arr.every(twenteAnswer.pickups, (p) => p.putOut === undefined))
    }))

  it.effect("refuses a put-out rule under a key Kliko does not know, such as GRAY", () =>
    Effect.sync(() => {
      const avri = byId("avri")
      const rule = avri.putOut?.GREY
      assert.isDefined(rule)
      assert.doesNotThrow(() => Tenant.decodeTenant({ ...avri, putOut: { GREY: rule } }))
      assert.throws(() => Tenant.decodeTenant({ ...avri, putOut: { GRAY: rule } }))
      assert.throws(() => Tenant.decodeTenant({ ...avri, putOut: { GREY: rule, Grey: rule } }))
    }))
})

describe("an empty Ximmio calendar in the cache", () => {
  // The owner's decision of 18 December 2026: Ximmio's empty answer can be an outage (see VERIFICATION.md).
  it.effect("every Ximmio collector has the cache believe an empty calendar for five minutes only", () =>
    Effect.gen(function*() {
      assert.isTrue(Duration.equals(EMPTY_SCHEDULE_FRESH, Duration.minutes(5)))
      const all = yield* collectors
      assert.strictEqual(all.length, Tenant.tenants.length)
      for (const collector of all) {
        assert.isTrue(collector.emptyScheduleFresh !== undefined && Duration.equals(collector.emptyScheduleFresh, EMPTY_SCHEDULE_FRESH), collector.id)
      }
    }).pipe(Effect.provide(Ximmio.layerTest())))
})
