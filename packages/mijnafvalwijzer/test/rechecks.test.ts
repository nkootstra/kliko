import { assert, describe, it } from "@effect/vitest"
import * as Arr from "effect/Array"
import { RECHECKS, pendingRechecks, recheckDue } from "./rechecks.ts"

describe("candidate rechecks", () => {
  it("waits until the day after the announced date in Amsterdam", () => {
    assert.isFalse(recheckDue("2026-12-28", "2026-12-27"))
    assert.isFalse(recheckDue("2026-12-28", "2026-12-28"))
    assert.isTrue(recheckDue("2026-12-28", "2026-12-29"))
    assert.isFalse(recheckDue("2027-01-01", "2027-01-01"))
    assert.isTrue(recheckDue("2027-01-01", "2027-01-02"))
  })

  it("reports each code once and omits municipalities already under test", () => {
    const codes = Arr.map(RECHECKS, (r) => r.code)
    assert.deepStrictEqual(Arr.dedupe(codes), codes)
    assert.deepStrictEqual(pendingRechecks([]), RECHECKS)
    assert.deepStrictEqual(pendingRechecks(codes), [])
  })
})
