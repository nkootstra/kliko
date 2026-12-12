/**
 * The registry is internally consistent: no municipality twice, ROVA's
 * numbers unique, and nothing upcoming or excluded routed to ROVA.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Arr from "effect/Array"
import { Coverage, Registry } from "../src/index.ts"

const { registry } = Registry
const served = Arr.map(registry.served, (s) => s.municipality.code)

describe("registry", () => {
  it("lists each served municipality and each ROVA number once", () => {
    assert.strictEqual(Arr.dedupe(served).length, served.length)
    const ids = Arr.map(registry.served, (s) => s.rovaId)
    assert.strictEqual(Arr.dedupe(ids).length, ids.length)
  })

  it("routes no excluded or upcoming municipality to ROVA", () => {
    for (const e of registry.excluded) assert.notInclude(served, e.municipality.code)
    for (const u of registry.upcoming) assert.notInclude(served, u.municipality.code)
  })

  it("shows upcoming municipalities in the coverage list without counting them", () => {
    const [entry] = Coverage.entries
    assert.strictEqual(entry?.served.length, registry.served.length)
    assert.deepStrictEqual(Arr.map(entry?.upcoming ?? [], (u) => u.municipality.name), ["Leusden", "De Bilt", "Arnhem"])
  })
})
