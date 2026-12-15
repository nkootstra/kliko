/**
 * The registry and type rules are consistent: each municipality once, never
 * one it leaves out, the coverage list in step, and every stream seen live
 * with days has a rule.
 */
import { assert, describe, it } from "@effect/vitest"
import { PickupType } from "@kliko/core"
import * as Arr from "effect/Array"
import { Coverage, Registry, ReinisPickupType } from "../src/index.ts"

describe("registry", () => {
  it("serves Voorne aan Zee, with the name Reinis gives it, and leaves Nissewaard out", () => {
    const served = Arr.map(Registry.registry.served, (s) => [s.municipality.code, s.reinisName])
    assert.deepStrictEqual(served, [["1992", "Voorne aan Zee"]])
    const excluded = Arr.map(Registry.registry.excluded, (x) => x.municipality.code)
    assert.deepStrictEqual(excluded, ["1930"])
    assert.deepStrictEqual(Arr.intersection(Arr.map(served, ([code]) => code ?? ""), excluded), [])
  })

  it("is the coverage list", () => {
    assert.deepStrictEqual(Arr.map(Coverage.entries, (e) => [e.platform, e.name, e.served.length]), [["Reinis", "Reinis", 1]])
  })
})

describe("type rules", () => {
  it("cover every stream seen with days in the live calendars (December 2026)", () => {
    const seen = ["rest", "gft", "opk", "pmd", "kerstbomen"]
    assert.deepStrictEqual(Arr.map(seen, (t) => PickupType.key(ReinisPickupType.fromStream(t))), ["GREY", "GREEN", "PAPER", "PACKAGES", "TREE"])
  })

  it("leave any other stream unverified, never a bin to put out", () => {
    for (const title of ["textiel", "grofvuil", "GFT", "glas"]) {
      const type = ReinisPickupType.fromStream(title)
      assert.isTrue(PickupType.isUnverified(type), title)
      assert.isFalse(PickupType.isKerbside(type), title)
    }
  })
})
