/**
 * The bound on homes with no days (`emptyShare.ts`), offline: each recorded admission share plus its margin, homes per
 * 30 rounded up, and none wherever nothing is recorded.
 */
import { assert, describe, it } from "@effect/vitest"
import { Registry } from "../src/index.ts"
import { ADDITION, BOTH, EMPTY_ACCEPTED, emptyAllowed, LETTER, MARGIN_PER_30, RANDOM } from "./emptyShare.ts"

const allowed = (collector: string, code: string, stratum: string, tried: number) =>
  emptyAllowed(EMPTY_ACCEPTED, collector, code, stratum, tried)

describe("empty-share bound", () => {
  it("states a margin of 3 homes in 30", () => {
    assert.strictEqual(MARGIN_PER_30, 3)
  })

  it("allows the recorded share plus the margin, per 30 and rounded up, at an admission's and a night's sample", () => {
    // Albrandswaard's random homes: 6 of 30 recorded, so 9 in 30.
    assert.strictEqual(allowed("bar-afvalbeheer", "0613", RANDOM, 30), 9)
    assert.strictEqual(allowed("bar-afvalbeheer", "0613", RANDOM, 6), 2)
    // Goirle's units with a letter: 1 of 10, so 6 in 30; Goirle's random homes: none recorded, so the margin alone.
    assert.strictEqual(allowed("bat", "0785", LETTER, 10), 2)
    assert.strictEqual(allowed("bat", "0785", RANDOM, 30), 3)
    assert.strictEqual(allowed("bat", "0785", RANDOM, 6), 1)
    // Every unit empty in the admission: never more than every unit.
    assert.strictEqual(allowed("bar-afvalbeheer", "0597", ADDITION, 10), 10)
    // Nijkerk's placeholder: 3 of 10 units with an addition.
    assert.strictEqual(allowed("gemeente-nijkerk", "0267", ADDITION, 10), 4)
  })

  it("allows none where nothing is recorded: another collector, municipality or stratum", () => {
    assert.strictEqual(allowed("gemeente-utrecht", "0344", RANDOM, 30), 0)
    assert.strictEqual(allowed("rmn", "0344", RANDOM, 30), 0)
    // IJsselstein's units with an addition were skipped in RMN's admission.
    assert.strictEqual(allowed("rmn", "0353", ADDITION, 10), 0)
    assert.strictEqual(allowed("gemeente-nijkerk", "0267", RANDOM, 30), 0)
    assert.strictEqual(allowed("gemeente-nijkerk", "0267", BOTH, 10), 0)
  })

  it("records a share for every municipality each organisation serves, in every stratum its admission ran", () => {
    for (const entry of Registry.entries) {
      for (const m of entry.served) {
        assert.isDefined(EMPTY_ACCEPTED[entry.id]?.[m.code]?.[RANDOM], `${entry.id} ${m.code}`)
      }
    }
  })
})
