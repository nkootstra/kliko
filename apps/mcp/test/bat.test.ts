/**
 * Oisterwijk once BurgerPortaal is unpaused: Opzet still leaves it out at
 * Afvalstoffendienst (the reason Kliko gives while BurgerPortaal is paused),
 * and BAT serves it from 4 January 2027. The Calendar must start with both,
 * and route Oisterwijk to BAT, before its first day and after.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Burgerportaal from "@kliko/burgerportaal"
import { Calendar, Locator, Municipality, PlainDate, ResponseCache, Testing } from "@kliko/core"
import * as Opzet from "@kliko/opzet"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { TestClock } from "effect/testing"
import { burgerportaalHomes } from "./harness.ts"

const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))
const oisterwijk = { postCode: "0181ZZ", houseNumber: 1 }

/** Every Opzet collector and every BurgerPortaal organisation, as the Worker lists them once BurgerPortaal is unpaused. */
const collectors = Effect.map(
  Effect.all([Opzet.collectors, Burgerportaal.collectorsOf(Burgerportaal.Registry.entries)]),
  ([opzet, burgerportaal]) => Arr.appendAll(opzet, burgerportaal)
)

const stack = Layer.unwrap(Effect.map(
  Testing.makeLocator({ "0181ZZ": [Municipality.make("0824", "Oisterwijk")] }),
  (locator) =>
    Calendar.layer(collectors).pipe(
      Layer.provide(ResponseCache.layerNone),
      Layer.provide(Layer.succeed(Locator.Locator, locator)),
      Layer.provide(Opzet.Opzet.layerTest()),
      Layer.provide(Burgerportaal.Burgerportaal.layerTest(burgerportaalHomes))
    )
))

describe("Oisterwijk with BurgerPortaal unpaused", () => {
  it("is left out at Afvalstoffendienst (Opzet) and started at BAT on 4 January 2027", () => {
    const afvalstoffendienst = Opzet.Deployment.deployments.find((d) => d.id === "afvalstoffendienst")
    assert.isTrue(afvalstoffendienst?.excluded.some((e) => e.municipality.code === "0824"))
    const bat = Burgerportaal.Registry.entries.find((e) => e.id === "bat")
    assert.deepStrictEqual(bat?.starts.map((s) => `${s.municipality.code} ${s.firstDay}`), ["0824 2027-01-04"])
  })

  it.effect("starts the Calendar and routes Oisterwijk to BAT, the days before 4 January a gap naming Afvalstoffendienst", () =>
    Effect.gen(function*() {
      yield* at("2026-12-20T10:00:00Z")
      const calendar = yield* Calendar.Calendar
      const before = yield* calendar.resolve(oisterwijk)
      assert.strictEqual(before.collector.name, "BAT (Brabants Afval Team)")
      const answer = yield* calendar.answer(before, {
        from: PlainDate.PlainDate.make("2026-12-20"),
        to: PlainDate.PlainDate.make("2027-01-10")
      })
      assert.deepStrictEqual(Arr.map(answer.pickups, (p) => p.date), ["2027-01-05"])
      assert.deepStrictEqual(Arr.map(answer.gaps, (g) => `${g._tag} ${g.days.from}..${g.days.to}`), ["BeforeStart 2026-12-20..2027-01-03"])
      yield* at("2027-01-04T10:00:00Z")
      const after = yield* calendar.resolve(oisterwijk)
      assert.strictEqual(after.collector.name, "BAT (Brabants Afval Team)")
    }).pipe(Effect.provide(stack)))
})
