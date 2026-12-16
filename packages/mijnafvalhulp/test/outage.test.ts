/**
 * The nightly outage alarm (`outage.ts`): Afvalhulp refusing more than half
 * of the sampled plain addresses fails the live check, as it did on the
 * evening of 14 December 2026; an ordinary night's few refusals do not.
 */
import { assert, describe, it } from "@effect/vitest"
import { outage } from "./outage.ts"

const tally = (plainTried: number, missedPlain: number, notListedPlain: number) => ({ plainTried, missedPlain, notListedPlain })

describe("the outage alarm", () => {
  it("fails a night where Afvalhulp refuses every plain address", () => {
    assert.isTrue(outage(tally(6, 0, 6)))
    assert.isTrue(outage(tally(6, 6, 0)))
  })

  it("counts refusals not found and not listed together", () => {
    assert.isTrue(outage(tally(6, 2, 2)))
  })

  it("passes an ordinary night, and exactly half", () => {
    assert.isFalse(outage(tally(6, 0, 1)))
    assert.isFalse(outage(tally(30, 1, 3)))
    assert.isFalse(outage(tally(6, 1, 2)))
  })

  it("does not judge fewer than four plain addresses", () => {
    assert.isFalse(outage(tally(3, 0, 3)))
    assert.isTrue(outage(tally(4, 0, 3)))
  })
})
