/**
 * The registry: Amsterdam only, the attribution its licence asks for, and an
 * even/odd reading for every ISO week-year it lets the calendar reach.
 */
import { assert, describe, it } from "@effect/vitest"
import { PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Option from "effect/Option"
import { Coverage, IsoWeek, Registry, Rule } from "../src/index.ts"

const parityUntil = (today: string, parity: Rule.ParitySettings = Registry.registry.parity) =>
  Option.getOrNull(Rule.knownUntil(Rule.Recurrence.Parity({ days: [1], even: true }), PlainDate.PlainDate.make(today), parity))

describe("registry", () => {
  it("serves only Amsterdam (CBS 0363), which Weesp is part of", () => {
    assert.deepStrictEqual(Arr.map(Registry.registry.served, (m) => [String(m.code), m.name]), [["0363", "Amsterdam"]])
    assert.deepStrictEqual(Registry.registry.excluded, [])
  })

  it("credits Amsterdam as its CC BY licence asks, in the collector's attribution", () => {
    assert.include(Registry.registry.attribution.text, "Gemeente Amsterdam")
    assert.include(Registry.registry.attribution.text, "CC BY 4.0")
    assert.include(Registry.registry.attribution.text, "worked out by Kliko")
    assert.isTrue(Registry.registry.attribution.source.startsWith("https://"))
  })

  it("lists one coverage entry, on its own platform", () => {
    assert.deepStrictEqual(Arr.map(Coverage.entries, (e) => [e.platform, e.name]), [["Amsterdam open data", "Gemeente Amsterdam"]])
  })

  it("lets even/odd weeks run only to the end of 2026's 53 weeks, until a turn is recorded", () => {
    assert.strictEqual(parityUntil("2026-12-13"), IsoWeek.lastDayOf(2026))
    assert.strictEqual(parityUntil("2026-12-13"), "2027-01-03")
    assert.isNull(parityUntil("2027-01-04"))
  })

  it("the nightly reminder (five days before the end) is due from 29 December 2026", () => {
    const left = (today: string) => PlainDate.daysBetween(PlainDate.PlainDate.make(today), PlainDate.PlainDate.make(parityUntil(today) ?? today))
    assert.isAbove(left("2026-12-28"), 5)
    assert.isAtMost(left("2026-12-29"), 5)
  })
})
