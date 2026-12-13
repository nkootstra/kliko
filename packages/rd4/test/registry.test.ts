/**
 * The registry and type rules are consistent: no municipality twice (across
 * the three collectors too), ids unique, the coverage list in step, every
 * put-out rule on a code that is a collection, and every code seen live has
 * a rule.
 */
import { assert, describe, it } from "@effect/vitest"
import { PickupType } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import { Coverage, Rd4PickupType, Registry } from "../src/index.ts"

const served = Arr.flatMap(Registry.entries, (e) => Arr.map(e.served, (m) => m.code))

describe("registry", () => {
  it("lists each municipality once across the collectors, and each collector id once", () => {
    assert.strictEqual(Arr.dedupe(served).length, served.length)
    assert.strictEqual(served.length, 13)
    const ids = Arr.map(Registry.entries, (e) => e.id)
    assert.deepStrictEqual(ids, Arr.dedupe(ids))
  })

  it("is the coverage list, entry for entry", () => {
    assert.deepStrictEqual(
      Arr.map(Coverage.entries, (e) => [e.platform, e.name, e.served.length]),
      [["Rd4", "Rd4", 10], ["Rd4", "Gemeente Maastricht", 1], ["Rd4", "Geul en Maas", 2]]
    )
  })

  it("puts a rule only on codes that are a collection at the door", () => {
    for (const entry of Registry.entries) {
      for (const code of Record.keys(entry.putOut)) {
        const type = Rd4PickupType.fromCode(code)
        assert.isTrue(Option.isSome(type), `${entry.id}: ${code} is skipped`)
        assert.isTrue(Option.match(type, { onNone: () => false, onSome: PickupType.isKerbside }), `${entry.id}: ${code} is not kerbside`)
      }
    }
  })
})

describe("type rules", () => {
  it("cover every code seen in the live calendars (December 2026)", () => {
    const seen = ["residual_waste", "gft", "paper", "pmd", "christmas_trees", "best_bag", "pruning_waste", "textile"]
    for (const code of seen) assert.isTrue(Record.has(Rd4PickupType.rules, code), code)
  })

  it("show the BEST-tas as a kerbside collection under its own name, never as textiles", () => {
    const type = Option.getOrThrow(Rd4PickupType.fromCode("best_bag"))
    assert.strictEqual(PickupType.key(type), "BEST-tas")
    assert.isTrue(PickupType.isKerbside(type))
    assert.notStrictEqual(PickupType.key(type), "TEXTILE")
  })

  it("never offer pruning waste as a collection: Rd4 collects it only by appointment", () => {
    assert.isTrue(Option.isNone(Rd4PickupType.fromCode("pruning_waste")))
  })

  it("leave an unseen code unverified, never a bin to put out", () => {
    const type = Option.getOrThrow(Rd4PickupType.fromCode("garden_waste"))
    assert.isTrue(PickupType.isUnverified(type))
    assert.isFalse(PickupType.isKerbside(type))
  })
})

describe("put-out times", () => {
  it("records an earliest time only where the collector's own text states it", () => {
    const timed = Arr.flatMap(Registry.entries, (entry) =>
      Arr.filter(Record.values(entry.putOut), (rule) => rule.earliest !== undefined))
    assert.isAbove(timed.length, 0)
    for (const rule of timed) {
      assert.include(rule.instruction, (rule.earliest ?? "").replace(":", "."))
    }
  })
})
