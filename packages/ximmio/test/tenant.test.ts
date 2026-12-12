/**
 * The tenant registry: every tenant is asked on its own host with its own
 * company code, and no municipality or company code belongs to two tenants.
 */
import { assert, describe, it } from "@effect/vitest"
import { Calendar, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import { collectors, Tenant, Testing, Ximmio } from "../src/index.ts"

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
})
