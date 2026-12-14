/**
 * The live test's choice for a deployment whose first day is still ahead,
 * offline: two fake deployments on one municipality, one handing it over and
 * one starting the day after.
 */
import { assert, describe, it } from "@effect/vitest"
import { Calendar, PlainDate, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { TestClock } from "effect/testing"
import { collectorsFor, type Deployment, Opzet, Testing } from "../src/index.ts"
import { dar, firstServed, hvc } from "./helpers.ts"
import { aloneBeforeStart, deploymentsFor } from "./liveStart.ts"

const d = (s: string) => PlainDate.PlainDate.make(s)
const muni = firstServed(hvc)
const old: Deployment.Deployment = { ...hvc, served: [muni], handovers: [{ municipality: muni, lastDay: d("2026-12-31"), to: "Dar" }], starts: [] }
const fresh: Deployment.Deployment = { ...dar, served: [muni], handovers: [], starts: [{ municipality: muni, firstDay: d("2027-01-01") }] }
const both: readonly [Deployment.Deployment, Deployment.Deployment] = [old, fresh]
const darData: Testing.FakeDeployment = { ...Testing.defaultData, host: dar.host }

/** Who answers `0000ZZ 1` on the deployments the live test would ask. */
const resolvedBy = (deployments: Parameters<typeof collectorsFor>[0]) =>
  Effect.gen(function*() {
    const calendar = yield* Calendar.Calendar
    return (yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })).collector.id
  }).pipe(
    Effect.provide(
      Calendar.layer(collectorsFor(deployments)).pipe(
        Layer.provide(Opzet.layerTest(Testing.defaultData, darData)),
        Layer.provide(ResponseCache.layerNone),
        Layer.provide(CoreTesting.layerLocator({ "0000ZZ": [muni] }))
      )
    )
  )

describe("the live test before a first day", () => {
  it.effect("asks a deployment alone while another serves the municipality until its first day, then all of them", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-20T10:00:00Z")))
      const before = d("2026-12-20")
      assert.isTrue(aloneBeforeStart(both, fresh, muni, before))
      assert.deepStrictEqual(deploymentsFor(both, fresh, muni, before), [fresh])
      // The real stack resolves at the deployment that hands over; alone, the one that starts answers.
      assert.strictEqual(yield* resolvedBy(both), "hvc")
      assert.strictEqual(yield* resolvedBy(deploymentsFor(both, fresh, muni, before)), "dar")
      // From the first day, or with no other deployment before it, the real stack already routes there.
      assert.isFalse(aloneBeforeStart(both, fresh, muni, d("2027-01-01")))
      assert.isFalse(aloneBeforeStart([fresh], fresh, muni, before))
      assert.isFalse(aloneBeforeStart(both, old, muni, before), "a deployment that hands over is not starting")
    }))
})
