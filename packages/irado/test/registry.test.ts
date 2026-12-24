/**
 * The registry and type rules are consistent: no municipality twice, ids
 * unique, the coverage list in step, every put-out rule on a stream that is a
 * bin at the door and quoting its own time, and every stream seen live with
 * days has a rule.
 */
import { assert, describe, it } from "@effect/vitest"
import { PickupType } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Record from "effect/Record"
import { Coverage, IradoPickupType, Registry } from "../src/index.ts"

const served = Arr.flatMap(Registry.entries, (e) => Arr.map(e.served, (m) => m.code))

describe("registry", () => {
  it("lists each municipality once across the entries, never one it leaves out, and each collector id once", () => {
    assert.deepStrictEqual(served, Arr.dedupe(served))
    assert.deepStrictEqual(served, ["0606", "0622", "0502"])
    const excluded = Arr.flatMap(Registry.entries, (e) => Arr.map(e.excluded, (x) => x.municipality.code))
    assert.deepStrictEqual(Arr.intersection(served, excluded), [])
    const ids = Arr.map(Registry.entries, (e) => e.id)
    assert.deepStrictEqual(ids, Arr.dedupe(ids))
  })

  it("is the coverage list, entry for entry", () => {
    assert.deepStrictEqual(
      Arr.map(Coverage.entries, (e) => [e.platform, e.name, e.served.length]),
      [["Irado", "Irado", 1], ["Irado", "Irado", 1], ["Irado", "Irado", 1]]
    )
  })

  it("puts a rule only on streams that are a bin at the door", () => {
    for (const entry of Registry.entries) {
      for (const code of Record.keys(entry.putOut)) {
        assert.isTrue(PickupType.isKerbside(IradoPickupType.fromCode(code)), `${entry.id}: ${code}`)
      }
    }
  })

  it("records an earliest time only where Irado's own text states it", () => {
    const timed = Arr.flatMap(Registry.entries, (entry) => Arr.filter(Record.values(entry.putOut), (rule) => rule.earliest !== undefined))
    assert.isAbove(timed.length, 0)
    for (const rule of timed) {
      // `06:00` is written `6.00` in Irado's text.
      assert.include(rule.instruction, (rule.earliest ?? "").replace(":", ".").replace(/^0/, ""))
    }
  })
})

describe("type rules", () => {
  it("cover every stream seen with days in the live calendars (December 2026)", () => {
    for (const code of ["rest", "gft", "papier"]) assert.isFalse(PickupType.isUnverified(IradoPickupType.fromCode(code)), code)
  })

  it("leave kunststof (listed by Irado, never seen with days) and any other name unverified, never a bin to put out", () => {
    for (const code of ["kunststof", "textiel"]) {
      const type = IradoPickupType.fromCode(code)
      assert.isTrue(PickupType.isUnverified(type), code)
      assert.isFalse(PickupType.isKerbside(type), code)
    }
  })
})
