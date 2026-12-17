/**
 * BAT's registry entry over the in-memory BurgerPortaal: Tilburg, Oisterwijk
 * from 4 January 2027 with Afvalstoffendienst named until then, its code
 * table (Tilburg's two-compartment bins under BAT's own names, Oisterwijk's
 * one bin per stream), Tilburg's put-out rule, and an empty calendar never
 * "no pickups".
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Calendar, Locator, Municipality, PickupType, PlainDate, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Order from "effect/Order"
import * as TestClock from "effect/testing/TestClock"
import { Burgerportaal, collectorsOf, Registry, Testing, toCollector } from "../src/index.ts"

const BAT = Registry.entries.find((e) => e.id === "bat")
const bat = (): Registry.Entry => {
  if (BAT === undefined) throw new Error("no BAT entry")
  return BAT
}

const range = (from: string, to: string) => ({ from: PlainDate.PlainDate.make(from), to: PlainDate.PlainDate.make(to) })
const query = (input: Address.AddressInput) => Effect.orDie(Address.toQuery(input))
const collector = Effect.map(Effect.service(Burgerportaal), (api) => toCollector(bat(), api))
const failure = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.map(Effect.exit(effect), (exit) => (Exit.isFailure(exit) ? JSON.stringify(exit.cause) : "succeeded"))
const keys = (schedules: ReadonlyArray<{ readonly type: PickupType.PickupType }>) =>
  Arr.sort(Arr.map(schedules, (s) => PickupType.key(s.type)), Order.String)

/** Tilburg's bins, every two weeks, and the Christmas tree. */
const tilburg = [
  ...Arr.map(Testing.every("2026-12-21", 14, "2027-12-31"), (date) => ({ date, fraction: "REST-GFTe" })),
  ...Arr.map(Testing.every("2026-12-28", 14, "2027-12-31"), (date) => ({ date, fraction: "PAPIER-PMD" })),
  { date: "2027-01-13", fraction: "KERSTBO" }
]
/** Oisterwijk's bins, as BurgerPortaal lists them already: from 1 January, three days before BAT's first. */
const oisterwijk = [
  ...Arr.map(Testing.every("2027-01-02", 7, "2027-12-31"), (date) => ({ date, fraction: "REST-O" })),
  ...Arr.map(Testing.every("2027-01-05", 14, "2027-12-31"), (date) => ({ date, fraction: "GFT-O" })),
  ...Arr.map(Testing.every("2027-01-01", 28, "2027-12-31"), (date) => ({ date, fraction: "PAPIER-O" })),
  ...Arr.map(Testing.every("2027-01-06", 14, "2027-12-31"), (date) => ({ date, fraction: "PMD-O" })),
  // A day either side of midnight on 3 January: BurgerPortaal's 3rd is never shown, its 4th always is.
  { date: "2027-01-03", fraction: "PMD-O" },
  { date: "2027-01-04", fraction: "GFT-O" }
]
/** Goirle's bins: residual waste and GFT each in its own bin, paper and PMD in the two-compartment one, and the tree. */
const goirle = [
  ...Arr.map(Testing.every("2026-12-22", 14, "2027-12-31"), (date) => ({ date, fraction: "REST" })),
  ...Arr.map(Testing.every("2026-12-29", 14, "2027-12-31"), (date) => ({ date, fraction: "GFTe" })),
  ...Arr.map(Testing.every("2026-12-23", 14, "2027-12-31"), (date) => ({ date, fraction: "PAPIER-PMD" })),
  { date: "2027-01-14", fraction: "KERSTBO" }
]
/**
 * Homes at BAT's organisation: Tilburg (0190ZZ), Oisterwijk (0191ZZ), a Tilburg flat (0192ZZ 3), one BurgerPortaal
 * places in Heusden, an Oisterwijk home listed under Tilburg's codes (0194ZZ), and Goirle (0195ZZ).
 */
const fake: Testing.FakeBurgerportaal = {
  [bat().organisationId]: [
    { postCode: "0190ZZ", houseNumber: 1, addition: "", municipalityId: "0855", pickups: tilburg },
    { postCode: "0191ZZ", houseNumber: 1, addition: "", municipalityId: "0824", pickups: oisterwijk },
    { postCode: "0192ZZ", houseNumber: 3, addition: "", municipalityId: "0855", pickups: [] },
    { postCode: "0193ZZ", houseNumber: 1, addition: "", municipalityId: "0797", pickups: tilburg },
    // An Oisterwijk home under Tilburg's codes: Tilburg's rule is Tilburg's own, never shown here.
    { postCode: "0194ZZ", houseNumber: 1, addition: "", municipalityId: "0824", pickups: tilburg },
    { postCode: "0195ZZ", houseNumber: 1, addition: "", municipalityId: "0785", pickups: goirle }
  ]
}
const layer = Burgerportaal.layerTest(fake)

describe("BAT's registry entry", () => {
  it("serves Tilburg and Goirle, and Oisterwijk from 4 January 2027 with Afvalstoffendienst named until then", () => {
    const entry = bat()
    assert.strictEqual(entry.website, "https://21burgerportaal.mendixcloud.com/p/tilburg/landing/")
    assert.deepStrictEqual(Arr.map(entry.served, (m) => `${m.code} ${m.name}`), ["0855 Tilburg", "0824 Oisterwijk", "0785 Goirle"])
    assert.deepStrictEqual(Arr.map(entry.starts, (s) => ({ ...s })), [{
      municipality: Municipality.make("0824", "Oisterwijk"),
      firstDay: PlainDate.PlainDate.make("2027-01-04"),
      previous: { collector: "Afvalstoffendienst", website: "https://www.oisterwijk.nl/afval/afvalkalender" }
    }])
    assert.deepStrictEqual(entry.excluded, [])
    assert.strictEqual(entry.emptyCalendar, "Unproven")
  })
})

describe("BAT's collector", () => {
  it.effect("shows Tilburg's two-compartment bins under BAT's own names, put out from 20.00 the evening before", () =>
    Effect.gen(function*() {
      const c = yield* collector
      const [home] = yield* c.findAddresses(yield* query({ postCode: "0190ZZ", houseNumber: 1 }))
      const got = yield* c.schedules({ addressId: home.id, ...range("2027-01-01", "2027-01-31") })
      assert.deepStrictEqual(keys(got), ["Kerstbomen", "Papier/PMD", "Rest/GFTe"])
      // The Christmas trees: no Tilburg rule puts them at the door, so "check with your collector", never put out.
      const trees = got.find((s) => PickupType.key(s.type) === "Kerstbomen")?.type ?? PickupType.Grey
      assert.isTrue(PickupType.isUnverified(trees))
      assert.isFalse(PickupType.isKerbside(trees))
      // Each two-compartment bin is one kerbside collection: never only its residual or only its paper half.
      const bins = Arr.filter(got, (s) => PickupType.key(s.type) !== "Kerstbomen")
      assert.isTrue(Arr.every(bins, (s) => PickupType.isKerbside(s.type)))
      assert.isTrue(Arr.every(bins, (s) => s.putOut?.from === "EveningBefore" && s.putOut.earliest === "20:00"))
      assert.isTrue(Arr.every(bins, (s) => (s.putOut?.instruction ?? "").includes("uiterlijk 07.30 uur")), "art. 8, quoted")
    }).pipe(Effect.provide(layer)))

  it.effect("shows Oisterwijk's four bins, with no put-out time (none stated for BAT there yet)", () =>
    Effect.gen(function*() {
      const c = yield* collector
      const [home] = yield* c.findAddresses(yield* query({ postCode: "0191ZZ", houseNumber: 1 }))
      const got = yield* c.schedules({ addressId: home.id, ...range("2027-01-04", "2027-01-31") })
      assert.deepStrictEqual(keys(got), ["GREEN", "GREY", "PACKAGES", "PAPER"])
      assert.isTrue(Arr.every(got, (s) => s.putOut === undefined))
    }).pipe(Effect.provide(layer)))

  it.effect("never shows Tilburg's put-out rule in another member, even under Tilburg's codes", () =>
    Effect.gen(function*() {
      const c = yield* collector
      const [home] = yield* c.findAddresses(yield* query({ postCode: "0194ZZ", houseNumber: 1 }))
      const got = yield* c.schedules({ addressId: home.id, ...range("2027-01-04", "2027-01-31") })
      assert.deepStrictEqual(keys(got), ["Kerstbomen", "Papier/PMD", "Rest/GFTe"])
      assert.isTrue(Arr.every(got, (s) => s.putOut === undefined), "Tilburg's art. 8 is Tilburg's own")
    }).pipe(Effect.provide(layer)))

  it.effect("shows Goirle's bins with Goirle's own put-out rule, art. 8 lid 9 word for word, never Tilburg's", () =>
    Effect.gen(function*() {
      const c = yield* collector
      const [home] = yield* c.findAddresses(yield* query({ postCode: "0195ZZ", houseNumber: 1 }))
      const got = yield* c.schedules({ addressId: home.id, ...range("2027-01-01", "2027-01-31") })
      assert.deepStrictEqual(keys(got), ["GREEN", "GREY", "Kerstbomen", "Papier/PMD"])
      const bins = Arr.filter(got, (s) => PickupType.key(s.type) !== "Kerstbomen")
      assert.isTrue(Arr.every(bins, (s) => PickupType.isKerbside(s.type)))
      for (const s of bins) {
        // An edited quote fails.
        assert.deepStrictEqual(s.putOut, {
          from: "EveningBefore",
          earliest: "20:00",
          instruction: "Art. 8 lid 9: \"De rolcontainers worden aangeboden op de in het eerste lid aangegeven inzameldag " +
            "tussen 20:00 uur op de dag onmiddellijk voorafgaand aan de inzameldag en het tijdstip van komst van de " +
            "inzamelaar op de inzameldag, doch in ieder geval vóor 07:30 uur.\""
        })
        assert.notInclude(s.putOut?.instruction ?? "", "Art. 8 b", "Tilburg's text is Tilburg's own")
      }
      const trees = got.find((s) => PickupType.key(s.type) === "Kerstbomen")
      assert.isUndefined(trees?.putOut)
    }).pipe(Effect.provide(layer)))

  it.effect("a flat with no pickup at all is unavailable, never 'no pickups'", () =>
    Effect.gen(function*() {
      const result = yield* failure((yield* collector).schedules({ addressId: Address.AddressId.make("0192ZZ:3::"), ...range("2026-12-01", "2027-12-31") }))
      assert.include(result, "no days are listed for this address")
    }).pipe(Effect.provide(layer)))

  it.effect("an address BurgerPortaal places outside BAT's municipalities is unavailable, never answered as BAT's", () =>
    Effect.gen(function*() {
      const result = yield* failure((yield* collector).findAddresses(yield* query({ postCode: "0193ZZ", houseNumber: 1 })))
      assert.include(result, "a municipality this collector does not serve")
    }).pipe(Effect.provide(layer)))
})

describe("Oisterwijk through the Calendar, as BAT's entry answers it", () => {
  const stack = Layer.unwrap(Effect.map(
    CoreTesting.makeLocator({ "0191ZZ": [Municipality.make("0824", "Oisterwijk")] }),
    (locator) =>
      Calendar.layer(collectorsOf([bat()])).pipe(
        Layer.provide(ResponseCache.layerNone),
        Layer.provide(Layer.succeed(Locator.Locator, locator)),
        Layer.provide(layer)
      )
  ))
  const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))
  const dates = Effect.gen(function*() {
    const calendar = yield* Calendar.Calendar
    const located = yield* calendar.resolve({ postCode: "0191ZZ", houseNumber: 1 })
    const listed = yield* calendar.pickups(located, range("2027-01-01", "2027-01-09"))
    return { collector: located.collector.name, dates: Arr.dedupe(Arr.map(listed, (p) => p.date)) }
  })

  it.effect("shows BAT's days from 4 January only, before midnight and after", () =>
    Effect.gen(function*() {
      // 23:59 on 3 January in Amsterdam, then a second after midnight.
      yield* at("2027-01-03T22:59:00Z")
      const before = yield* dates
      yield* at("2027-01-03T23:00:01Z")
      const after = yield* dates
      // BurgerPortaal's 1, 2 and 3 January days are never shown: those days are Afvalstoffendienst's.
      assert.deepStrictEqual(before.dates, ["2027-01-04", "2027-01-05", "2027-01-06", "2027-01-09"])
      assert.deepStrictEqual(after.dates, before.dates)
      assert.strictEqual(after.collector, "BAT (Brabants Afval Team)")
      assert.isTrue(Arr.some(oisterwijk, (p) => p.date === "2027-01-01") && Arr.some(oisterwijk, (p) => p.date === "2027-01-02"))
    }).pipe(Effect.provide(stack)))

  it.effect("the days before BAT's first are a gap naming Afvalstoffendienst and its calendar, never 'no pickups'", () =>
    Effect.gen(function*() {
      yield* at("2027-01-03T22:59:00Z")
      const calendar = yield* Calendar.Calendar
      const located = yield* calendar.resolve({ postCode: "0191ZZ", houseNumber: 1 })
      const answer = yield* calendar.answer(located, range("2027-01-01", "2027-01-05"))
      assert.deepStrictEqual(Arr.map(answer.pickups, (p) => p.date), ["2027-01-04", "2027-01-05"])
      const [gap] = answer.gaps
      assert.strictEqual(answer.gaps.length, 1)
      assert.strictEqual(gap?._tag, "BeforeStart")
      assert.strictEqual(gap?.days.from, "2027-01-01")
      assert.strictEqual(gap?.days.to, "2027-01-03")
      assert.deepStrictEqual(gap?._tag === "BeforeStart" ? gap.previous : undefined, {
        collector: "Afvalstoffendienst",
        website: "https://www.oisterwijk.nl/afval/afvalkalender"
      })
    }).pipe(Effect.provide(stack)))
})
