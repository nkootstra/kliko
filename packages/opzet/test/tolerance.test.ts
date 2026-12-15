/**
 * The 1 in 30 allowance for homes without next year's calendar is the owner's decision per
 * deployment ("Stein, kept served 14 December 2026" and "Venray, admitted 15 December 2026" in
 * VERIFICATION.md). Every other deployment allows none. Widening the list without such a decision
 * fails here, offline, before any live run.
 */
import { assert, describe, it } from "@effect/vitest"
import { Deployment } from "../src/index.ts"
import { TOLERATES_ONE_IN_30 } from "./tolerance.ts"

describe("the 1 in 30 allowance", () => {
  it("is granted to RWM and Venray only, the owner's decisions", () => {
    assert.deepStrictEqual(TOLERATES_ONE_IN_30, ["rwm", "venray"])
  })

  it("names registered deployments", () => {
    const ids = Deployment.deployments.map((d) => d.id)
    TOLERATES_ONE_IN_30.forEach((id) => assert.include(ids, id))
  })
})
