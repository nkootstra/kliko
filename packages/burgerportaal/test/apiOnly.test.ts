import { assert, describe, it } from "@effect/vitest"
import { API_ONLY_RATE, countsAsApiOnly, isApiOnly, withinOneIn } from "./apiOnly.ts"
import type { UnknownReason } from "./oracle.ts"

describe("apiOnly: units only the data API knows, the owner's acceptance of 17 December 2026", () => {
  it("counts only the portal's 'no unit list', never another reason the portal gives up", () => {
    assert.isTrue(isApiOnly("no unit list"))
    const others: ReadonlyArray<UnknownReason | undefined> = [
      undefined,
      "validation on the unit's search",
      "validation on the bare number",
      "no listed unit matches",
      "no listed unit matches (one does with letter and addition joined)",
      "several listed units match",
      "no page",
      "no page after the unit choice"
    ]
    for (const reason of others) {
      assert.isFalse(isApiOnly(reason), String(reason))
    }
  })

  it("counts a home only when Kliko answered it, with days or none, never when the lookup failed", () => {
    assert.isTrue(countsAsApiOnly("no unit list", "days"))
    assert.isTrue(countsAsApiOnly("no unit list", "noDays"))
    assert.isFalse(countsAsApiOnly("no unit list", "error"), "a failed lookup, transient or not, still fails the run")
    assert.isFalse(countsAsApiOnly("no listed unit matches", "days"), "another reason the portal gives up still fails")
    assert.isFalse(countsAsApiOnly(undefined, "days"))
  })

  it("allows at most 1 in 30 homes per run, a run under 30 homes one", () => {
    assert.strictEqual(API_ONLY_RATE, 30)
    assert.isTrue(withinOneIn(0, 6, API_ONLY_RATE))
    assert.isTrue(withinOneIn(1, 6, API_ONLY_RATE))
    assert.isFalse(withinOneIn(2, 6, API_ONLY_RATE))
    assert.isTrue(withinOneIn(1, 30, API_ONLY_RATE))
    assert.isFalse(withinOneIn(2, 30, API_ONLY_RATE))
    assert.isTrue(withinOneIn(2, 60, API_ONLY_RATE))
    assert.isFalse(withinOneIn(3, 60, API_ONLY_RATE))
  })
})
