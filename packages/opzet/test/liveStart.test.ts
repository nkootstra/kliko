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
import * as Option from "effect/Option"
import { TestClock } from "effect/testing"
import { collectorsFor, type Deployment, Opzet, Testing } from "../src/index.ts"
import { dar, firstServed, hvc } from "./helpers.ts"
import { aloneBeforeStart, deploymentsFor, handedOver, judgedThrough, judgeHome, windowOf } from "./liveStart.ts"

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

/** The days Kliko shows `0000ZZ 1` from today through `to`, over both deployments, with who answered. */
const shownThrough = (to: (today: PlainDate.PlainDate) => PlainDate.PlainDate) =>
  Effect.gen(function*() {
    const calendar = yield* Calendar.Calendar
    const today = yield* PlainDate.today()
    const at = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })
    const days = yield* calendar.pickups(at, { from: today, to: to(today) })
    return { collector: at.collector.id, days: days.map((p) => p.date) }
  }).pipe(
    Effect.provide(
      Calendar.layer(collectorsFor(both)).pipe(
        Layer.provide(Opzet.layerTest(Testing.defaultData, darData)),
        Layer.provide(ResponseCache.layerNone),
        Layer.provide(CoreTesting.layerLocator({ "0000ZZ": [muni] }))
      )
    )
  )

describe("the live test around a handover's last day", () => {
  const window = windowOf(old, muni)

  it("reports the switch from the day after the last day, never on it", () => {
    assert.isTrue(Option.isNone(handedOver(window, d("2026-12-31"))))
    assert.deepStrictEqual(handedOver(window, d("2027-01-01")), Option.some(d("2026-12-31")))
    assert.isTrue(Option.isNone(handedOver(windowOf(fresh, muni), d("2027-06-01"))), "a deployment that starts hands nothing over")
  })

  it("reads through the last day, and across the switch in the last fortnight", () => {
    assert.strictEqual(judgedThrough(window, d("2026-12-10")), "2026-12-31")
    assert.strictEqual(judgedThrough(window, d("2026-12-17")), "2026-12-31")
    assert.strictEqual(judgedThrough(window, d("2026-12-18")), PlainDate.addDays(d("2026-12-18"), 400))
    assert.strictEqual(judgedThrough(window, d("2026-12-31")), PlainDate.addDays(d("2026-12-31"), 400))
    assert.strictEqual(judgedThrough(windowOf(fresh, muni), d("2026-12-31")), PlainDate.addDays(d("2026-12-31"), 400))
  })

  it("judges a home on the days across the switch when it reads across, else on its own days", () => {
    const days = (...dates: ReadonlyArray<string>) => dates.map((date) => ({ date: d(date) }))
    const reach = d("2026-12-17")
    // The last days hold no collection here: on its own days alone the home has no schedule,
    // across the switch the next deployment's days count.
    assert.strictEqual(judgeHome([], Option.none(), reach), "noSchedule")
    assert.strictEqual(judgeHome([], Option.some(days("2027-01-05")), reach), "nextYear")
    assert.strictEqual(judgeHome([], Option.some([]), reach), "noSchedule")
    // Own days only (before the last fortnight): the usual bar.
    assert.strictEqual(judgeHome(days("2026-12-10"), Option.none(), reach), "thisYearOnly")
    assert.strictEqual(judgeHome(days("2026-12-29"), Option.none(), reach), "nextYear")
    // Across, the own days are part of what is read: the verdict never ignores them.
    assert.strictEqual(judgeHome(days("2026-12-10"), Option.some(days("2026-12-10")), reach), "thisYearOnly")
  })

  it.effect("on 31 December a home still judged here has next year's days, the next deployment's", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-31T10:00:00Z")))
      const own = yield* shownThrough(() => d("2026-12-31"))
      const judged = yield* shownThrough((today) => judgedThrough(window, today))
      assert.strictEqual(judged.collector, "hvc")
      assert.isTrue(own.days.every((day) => day <= "2026-12-31"))
      const reach = CoreTesting.reach(d("2026-12-31"), window)
      assert.isTrue(judged.days.some((day) => day > "2026-12-31" && day > reach), "Kliko shows Dar's days after the switch")
      // From the day after, the municipality is the next deployment's: the old case is due, not sampled.
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-31T23:00:01Z")))
      assert.strictEqual((yield* shownThrough((today) => today)).collector, "dar")
    }))
})
