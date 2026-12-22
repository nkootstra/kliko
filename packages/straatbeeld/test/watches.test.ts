/** The Drimmelen watch's judgement, from a live sample's counts alone. */
import { assert, describe, it } from "@effect/vitest"
import { PlainDate, Testing as CoreTesting } from "@kliko/core"
import { PublicationWatch } from "@kliko/pdok/testing"
import * as Watches from "./watches.ts"

const verdictOf = (tally: Watches.Sampled) => PublicationWatch.verdict(Watches.drimmelen(tally))

describe("Drimmelen's watch", () => {
  it("still requires a pickup after January 2027 when the year turns", () => {
    const reach = (today: string) => Watches.drimmelenReach(CoreTesting.reach(PlainDate.PlainDate.make(today)))
    assert.strictEqual(reach("2026-12-31"), "2027-01-31")
    assert.strictEqual(reach("2027-01-01"), "2027-01-31")
    assert.strictEqual(reach("2027-01-18"), "2027-02-01")
  })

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

  it("at the year turn, before Drimmelen activates next year, every home has run out: not yet, never could not judge", () => {
    // Straatbeeld lists days from today through the end of the active year only. From 1 January until next year is
    // activated, Kliko answers every home "not published yet", and Straatbeeld answers it with no day either.
    const homes = [[], [], [], []].map(Watches.ranOut)
    assert.deepStrictEqual(homes, ["runOut", "runOut", "runOut", "runOut"])
    const tally = { tried: 4, nextYear: 0, thisYearOnly: 0, runOut: homes.filter((h) => h === "runOut").length, failed: homes.filter((h) => h !== "runOut") }
    assert.strictEqual(verdictOf(tally), "notYet")
  })

  it("keeps could not judge for real failures: Straatbeeld listing days Kliko does not show, or not answering for the home", () => {
    assert.match(Watches.ranOut(["2027-01-05|Restafval"]), /^failed:/)
    assert.match(Watches.ranOut(null), /^failed:/)
    const homes = [[], [], ["2027-01-05|Restafval"], null].map(Watches.ranOut)
    const tally = { tried: 4, nextYear: 0, thisYearOnly: 0, runOut: homes.filter((h) => h === "runOut").length, failed: homes.filter((h) => h !== "runOut") }
    assert.strictEqual(verdictOf(tally), "unjudged")
  })
})
