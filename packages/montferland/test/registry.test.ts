/**
 * The registry and fraction table are consistent: no municipality twice, the
 * coverage list in step, every put-out rule on a fraction that is a kerbside
 * collection, and every fraction the API describes has a rule.
 */
import { assert, describe, it } from "@effect/vitest"
import { PickupType } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Record from "effect/Record"
import { Coverage, MontferlandPickupType, Registry } from "../src/index.ts"

const served = Arr.flatMap(Registry.entries, (e) => Arr.map(e.served, (m) => m.code))
const excluded = Arr.flatMap(Registry.entries, (e) => Arr.map(e.excluded, (x) => x.municipality.code))
const [montferland] = Registry.entries

describe("registry", () => {
  it("lists each municipality once, and each collector id once", () => {
    assert.deepStrictEqual([...served, ...excluded], Arr.dedupe([...served, ...excluded]))
    assert.deepStrictEqual(Arr.sort([...served, ...excluded], Order.String), ["0299", "1955"])
    const ids = Arr.map(Registry.entries, (e) => e.id)
    assert.deepStrictEqual(ids, Arr.dedupe(ids))
  })

  it("is the coverage list, entry for entry", () => {
    assert.deepStrictEqual(
      Arr.map(Coverage.entries, (e) => [e.platform, e.name, e.served.length + e.excluded.length]),
      [["Montferland app", "Gemeente Montferland", 2]]
    )
  })

  it("puts a rule only on fractions that are a collection at the door", () => {
    for (const e of Registry.entries) {
      for (const fraction of Record.keys(e.putOut)) {
        const type = MontferlandPickupType.fromFraction(e.fractions, Number(fraction))
        assert.isTrue(Option.match(type, { onNone: () => false, onSome: PickupType.isKerbside }), `${e.id}: ${fraction}`)
      }
    }
  })
})

describe("fraction table", () => {
  it("covers every fraction the API describes (1, 2, 3, 10), each a container", () => {
    const keys = Arr.map([1, 2, 3, 10], (f) => PickupType.key(Option.getOrThrow(MontferlandPickupType.fromFraction(montferland.fractions, f))))
    assert.deepStrictEqual(keys, ["GREY", "GREEN", "PAPER", "PACKAGES"])
  })

  it("leaves an unseen fraction unverified, never a bin to put out", () => {
    const type = Option.getOrThrow(MontferlandPickupType.fromFraction(montferland.fractions, 4))
    assert.isTrue(PickupType.isUnverified(type))
    assert.isFalse(PickupType.isKerbside(type))
  })
})
