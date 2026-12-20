/**
 * The live test's outage alarm, offline: more than half of at least four
 * plain addresses unknown is an outage; fewer addresses, or half, is not.
 */
import { assert, describe, it } from "@effect/vitest"
import { outage } from "./outage.ts"

describe("outage", () => {
  it("fires when more than half of at least four plain addresses are unknown", () => {
    assert.isTrue(outage({ plainTried: 4, missedPlain: 3 }))
    assert.isTrue(outage({ plainTried: 30, missedPlain: 30 }))
    assert.isTrue(outage({ plainTried: 30, missedPlain: 16 }))
  })

  it("does not fire at half or less, or under four addresses", () => {
    assert.isFalse(outage({ plainTried: 4, missedPlain: 2 }))
    assert.isFalse(outage({ plainTried: 30, missedPlain: 15 }))
    assert.isFalse(outage({ plainTried: 30, missedPlain: 4 }))
    assert.isFalse(outage({ plainTried: 3, missedPlain: 3 }))
    assert.isFalse(outage({ plainTried: 0, missedPlain: 0 }))
  })
})
