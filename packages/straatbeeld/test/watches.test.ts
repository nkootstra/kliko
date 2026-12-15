/** The Drimmelen watch's judgement, from a live sample's counts alone. */
import { assert, describe, it } from "@effect/vitest"
import { PublicationWatch } from "@kliko/pdok/testing"
import * as Watches from "./watches.ts"

const verdictOf = (tally: Watches.Sampled) => PublicationWatch.verdict(Watches.drimmelen(tally))

describe("Drimmelen's watch", () => {
  it("homes with this year only are not yet", () => {
    assert.strictEqual(verdictOf({ tried: 4, nextYear: 0, runOut: 0, thisYearOnly: 3, failed: [] }), "notYet")
  })

  it("one home with next year is due, even if every other home has it too or a lookup failed", () => {
    assert.strictEqual(verdictOf({ tried: 4, nextYear: 4, runOut: 0, thisYearOnly: 0, failed: [] }), "due")
    assert.strictEqual(verdictOf({ tried: 4, nextYear: 1, runOut: 0, thisYearOnly: 2, failed: ["failed:x"] }), "due")
  })

  it("never passes on nothing: no home with a calendar, or a failed lookup, cannot be judged", () => {
    assert.strictEqual(verdictOf({ tried: 4, nextYear: 0, runOut: 0, thisYearOnly: 0, failed: [] }), "unjudged")
    assert.strictEqual(verdictOf({ tried: 0, nextYear: 0, runOut: 0, thisYearOnly: 0, failed: [] }), "unjudged")
    assert.strictEqual(verdictOf({ tried: 4, nextYear: 0, runOut: 0, thisYearOnly: 3, failed: ["failed:x"] }), "unjudged")
  })

  it("a home whose published year has run out is not yet: Straatbeeld answers for it, with nothing new", () => {
    assert.strictEqual(verdictOf({ tried: 4, nextYear: 0, runOut: 4, thisYearOnly: 0, failed: [] }), "notYet")
    assert.deepStrictEqual(Watches.drimmelen({ tried: 4, nextYear: 0, runOut: 3, thisYearOnly: 0, failed: [] }).unjudged, 1)
  })

  it("counts every home once", () => {
    const counts = Watches.drimmelen({ tried: 6, nextYear: 1, runOut: 0, thisYearOnly: 2, failed: ["failed:x"] })
    assert.deepStrictEqual(counts, { asked: 6, published: 1, notYet: 2, unjudged: 2, failed: ["failed:x"] })
  })
})
