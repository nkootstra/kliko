import { assert, describe, it } from "@effect/vitest"
import { API_ONLY_RATE, countsAsApiOnly, isApiOnly, nightWithinBound, perCollector, withinOneIn } from "./apiOnly.ts"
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

  it("judges a collector's night as a whole: its tests' homes and apiOnly summed, never one small test alone", () => {
    // A 2-home stratum with 1 apiOnly home passes only when the collector's whole night stays within 1 in 30.
    const night = [
      { collector: "rmn", tried: 6, apiOnly: 0 },
      { collector: "bat", tried: 6, apiOnly: 0 },
      { collector: "rmn", tried: 2, apiOnly: 1 },
      { collector: "rmn", tried: 2, apiOnly: 1 }
    ]
    assert.deepStrictEqual(perCollector(night), [{ collector: "rmn", tried: 10, apiOnly: 2 }, { collector: "bat", tried: 6, apiOnly: 0 }])
    const [rmn, bat] = perCollector(night)
    assert.isFalse(nightWithinBound(rmn ?? { collector: "rmn", tried: 0, apiOnly: 0 }), "2 of 10 is above 1 in 30")
    assert.isTrue(nightWithinBound(bat ?? { collector: "bat", tried: 0, apiOnly: 0 }))
    // A collector's first run counts in full: its apiOnly is never dropped.
    assert.deepStrictEqual(
      perCollector([{ collector: "bat", tried: 2, apiOnly: 1 }, { collector: "rmn", tried: 6, apiOnly: 0 }, { collector: "bat", tried: 6, apiOnly: 1 }]),
      [{ collector: "bat", tried: 8, apiOnly: 2 }, { collector: "rmn", tried: 6, apiOnly: 0 }]
    )
    assert.deepStrictEqual(perCollector([{ collector: "bat", tried: 2, apiOnly: 1 }]), [{ collector: "bat", tried: 2, apiOnly: 1 }])
    assert.isTrue(nightWithinBound({ collector: "rmn", tried: 10, apiOnly: 1 }), "a night under 30 homes may have one")
    assert.isTrue(nightWithinBound({ collector: "rmn", tried: 90, apiOnly: 3 }))
    assert.isFalse(nightWithinBound({ collector: "rmn", tried: 90, apiOnly: 4 }))
  })
})
