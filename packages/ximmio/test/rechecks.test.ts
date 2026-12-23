import { assert, describe, it } from "@effect/vitest"
import { PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Schema from "effect/Schema"
import { Tenant } from "../src/index.ts"
import { pendingRechecks, RECHECKS, recheckDue } from "./rechecks.ts"

describe("ACV rechecks", () => {
  it("dates every reminder with a real, zero-padded ISO date: a mistyped one would never fall due", () => {
    for (const r of RECHECKS) assert.isTrue(Schema.is(PlainDate.PlainDate)(r.after), `${r.name}: ${r.after}`)
  })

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
