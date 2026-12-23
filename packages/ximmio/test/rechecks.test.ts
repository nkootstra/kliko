import { assert, describe, it } from "@effect/vitest"
import * as Arr from "effect/Array"
import * as Order from "effect/Order"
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

  it("covers exactly the municipalities ACV is left out of for its 2027 gaps", () => {
    const acv = Tenant.tenants.find((t) => t.id === "acv")
    assert.deepStrictEqual(
      Arr.sort(Arr.map(RECHECKS, (r) => r.code), Order.String),
      Arr.sort(Arr.map(acv?.excluded ?? [], (e) => e.municipality.code), Order.String)
    )
  })
})
