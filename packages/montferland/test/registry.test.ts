/**
 * The registry and name table are consistent: no municipality twice, the
 * coverage list in step, every put-out rule on a name that is a kerbside
 * collection, and every name the afvalwijzer prints has a rule.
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
    assert.deepStrictEqual(Arr.sort([...served, ...excluded], Order.String), ["1955"])
    const ids = Arr.map(Registry.entries, (e) => e.id)
    assert.deepStrictEqual(ids, Arr.dedupe(ids))
  })

  it("is the coverage list, entry for entry", () => {
    assert.deepStrictEqual(
      Arr.map(Coverage.entries, (e) => [e.platform, e.name, e.served.length + e.excluded.length]),
      [["Montferland afvalwijzer", "Gemeente Montferland", 1]]
    )
  })

  it("puts a rule only on names that are a collection at the door", () => {
    Arr.forEach(Registry.entries, (e) =>
      Arr.forEach(Record.keys(e.putOut), (name) => {
        const type = MontferlandPickupType.fromName(e.names, name)
        assert.isTrue(Option.match(type, { onNone: () => false, onSome: PickupType.isKerbside }), `${e.id}: ${name}`)
      }))
  })
})

describe("name table", () => {
  it("covers every name the afvalwijzer printed in 2026 and 2027", () => {
    const keys = Arr.map(["Restafval", "GFT afval", "Papier", "PMD"], (n) => PickupType.key(Option.getOrThrow(MontferlandPickupType.fromName(montferland.names, n))))
    assert.deepStrictEqual(keys, ["GREY", "GREEN", "PAPER", "PACKAGES"])
  })

  it("leaves an unseen name unverified, never a bin to put out", () => {
    const type = Option.getOrThrow(MontferlandPickupType.fromName(montferland.names, "Kerstbomen"))
    assert.isTrue(PickupType.isUnverified(type))
    assert.isFalse(PickupType.isKerbside(type))
  })
})
