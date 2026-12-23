import { assert, describe, it } from "@effect/vitest"
import * as Arr from "effect/Array"
import { Tenant } from "../src/index.ts"
import { pendingRechecks, RECHECKS, recheckDue } from "./rechecks.ts"

describe("ACV rechecks", () => {
  it("waits until the day after its date", () => {
    assert.isFalse(recheckDue("2027-01-04", "2027-01-03"))
    assert.isFalse(recheckDue("2027-01-04", "2027-01-04"))
    assert.isTrue(recheckDue("2027-01-04", "2027-01-05"))
  })

  it("reports each code once and omits municipalities already under test", () => {
    const codes = Arr.map(RECHECKS, (r) => r.code)
    assert.deepStrictEqual(Arr.dedupe(codes), codes)
    assert.deepStrictEqual(pendingRechecks([]), RECHECKS)
    assert.deepStrictEqual(pendingRechecks(codes), [])
  })

  it("reminds only of municipalities ACV is left out of", () => {
    const acv = Tenant.tenants.find((t) => t.id === "acv")
    const excluded = Arr.map(acv?.excluded ?? [], (e) => e.municipality.code)
    assert.deepStrictEqual(Arr.filter(RECHECKS, (r) => !Arr.contains(excluded, r.code)), [])
  })
})
