/**
 * The Montferland watch's judgement: "due" only once no sampled home's paper
 * stops by February next year, never while one does, and "could not judge"
 * when no home had paper to judge or a lookup failed.
 */
import { assert, describe, it } from "@effect/vitest"
import { PublicationWatch } from "@kliko/pdok/testing"
import * as Watches from "./watches.ts"

describe("Montferland watch", () => {
  it("judges a home by how far its paper runs next year", () => {
    assert.strictEqual(Watches.judge(2027, ["2026-12-19", "2027-01-23", "2027-02-27"]), "short")
    assert.strictEqual(Watches.judge(2027, ["2027-01-23", "2027-03-27"]), "full")
    assert.strictEqual(Watches.judge(2027, ["2026-12-19"]), "none")
  })

  it("is not yet while one home is short, due once none is, and could not judge on nothing", () => {
    assert.strictEqual(PublicationWatch.verdict(Watches.reach({ paper: ["short", "full", "full"], failed: [] })), "notYet")
    assert.strictEqual(PublicationWatch.verdict(Watches.reach({ paper: ["full", "full", "none"], failed: [] })), "due")
    assert.strictEqual(PublicationWatch.verdict(Watches.reach({ paper: ["none"], failed: [] })), "unjudged")
    assert.strictEqual(PublicationWatch.verdict(Watches.reach({ paper: ["short"], failed: ["failed:TransportError"] })), "unjudged")
  })

  it("never says due when a lookup failed, however many homes are full", () => {
    const counts = Watches.reach({ paper: ["full", "full", "none"], failed: Array.from({ length: 25 }, () => "failed:printable: timeout") })
    assert.strictEqual(counts.published, 0)
    assert.strictEqual(PublicationWatch.verdict(counts), "unjudged")
  })

  it("on the recheck, says due only with at least 20 full homes of 30", () => {
    const full = (n: number, none: number) => Watches.reach({ paper: [...Array.from({ length: n }, () => "full" as const), ...Array.from({ length: none }, () => "none" as const)], failed: [] }, Watches.RECHECK_MIN_FULL)
    assert.strictEqual(PublicationWatch.verdict(full(19, 11)), "unjudged")
    assert.strictEqual(PublicationWatch.verdict(full(20, 10)), "due")
  })
})
