/**
 * The registry is internally consistent: no municipality twice, ROVA's
 * numbers unique, nothing upcoming or excluded routed to ROVA, and every
 * dated start a served municipality.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Arr from "effect/Array"
import { Coverage, Registry } from "../src/index.ts"
import { WITHDRAWN } from "./withdrawn.ts"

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

  it("dates only served municipalities, each once, none also upcoming", () => {
    const started = Arr.map(registry.starts, (s) => s.municipality.code)
    assert.strictEqual(Arr.dedupe(started).length, started.length)
    for (const code of started) assert.include(served, code)
    for (const u of registry.upcoming) assert.notInclude(started, u.municipality.code)
  })

  it("passes its starts to the collector's coverage and the coverage list", () => {
    const [entry] = Coverage.entries
    assert.deepStrictEqual(entry?.starts, registry.starts)
  })

  it("dates Leusden from 1 January 2027 and names Remondis until then", () => {
    const leusden = registry.served.find((s) => s.municipality.code === "0327")
    assert.strictEqual(leusden?.rovaId, 25)
    const start = registry.starts.find((s) => s.municipality.code === "0327")
    assert.strictEqual(start?.firstDay, "2027-01-01")
    assert.deepStrictEqual(start?.previous, {
      collector: "Remondis",
      website: "https://www.leusden.nl/afval/afvalkalender-mijn-afvalwijzer"
    })
  })

  it("keeps De Bilt upcoming, neither served nor dated, until a 30-home recheck (the owner's decision of 18 December 2026)", () => {
    const codes = (list: ReadonlyArray<{ readonly municipality: { readonly code: string } }>): ReadonlyArray<string> => Arr.map(list, (x) => x.municipality.code)
    assert.notInclude(codes(registry.served), "0310")
    assert.notInclude(codes(registry.starts), "0310")
    const deBilt = registry.upcoming.find((u) => u.municipality.code === "0310")
    const shown: unknown = deBilt && { rovaId: deBilt.rovaId, from: deBilt.from, until: deBilt.until }
    assert.deepStrictEqual(shown, { rovaId: 26, from: "2027-01-01", until: "PreZero" })
  })

  it("leaves Oost Gelre out, with ROVA's refusal as the reason, until ROVA answers again (the owner's decision of 18 December 2026)", () => {
    const codes = (list: ReadonlyArray<{ readonly municipality: { readonly code: string } }>): ReadonlyArray<string> => Arr.map(list, (x) => x.municipality.code)
    assert.notInclude(codes(registry.served), "1586")
    const out = registry.excluded.find((x) => x.municipality.code === "1586")
    assert.include(out?.reason ?? "", "adres_niet_in_werkgebied")
    assert.include(out?.reason ?? "", "until ROVA answers for it again")
  })

  it("every municipality the live watch waits on is left out, under ROVA's number", () => {
    for (const w of WITHDRAWN) {
      assert.isDefined(registry.excluded.find((x) => x.municipality.code === w.municipality.code), w.municipality.name)
      assert.notInclude(Arr.map(registry.served, (s) => s.rovaId), w.rovaId)
    }
  })

  it("shows upcoming municipalities in the coverage list without counting them", () => {
    const [entry] = Coverage.entries
    assert.strictEqual(entry?.served.length, registry.served.length)
    assert.deepStrictEqual(Arr.map(entry?.upcoming ?? [], (u) => u.municipality.name), ["De Bilt", "Arnhem"])
  })
})
