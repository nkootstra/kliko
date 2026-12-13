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

  it("numbers the weeks after 2026's week 53 afresh, as Amsterdam's own app does", () => {
    assert.deepStrictEqual(Arr.map(Registry.registry.parity.turns, (t) => [t.isoYear, t.parity]), [[2027, "iso"]])
    // Known two ISO years ahead; without the turn it would stop at the end of week 53.
    assert.strictEqual(parityUntil("2026-12-13"), IsoWeek.lastDayOf(2028))
    assert.strictEqual(parityUntil("2026-12-13", { from: 2026, turns: [] }), "2027-01-03")
    assert.isNull(parityUntil("2027-01-04", { from: 2026, turns: [] }))
  })

  it("the nightly reminder (five days before the end) is next due at 2032's week 53", () => {
    const left = (today: string) => PlainDate.daysBetween(PlainDate.PlainDate.make(today), PlainDate.PlainDate.make(parityUntil(today) ?? today))
    assert.isAbove(left("2026-12-29"), 5)
    assert.isAbove(left("2032-12-27"), 5)
    assert.isAtMost(left("2032-12-28"), 5)
  })
})
