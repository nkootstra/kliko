/**
 * The Montferland watch's judgement: "due" only once no sampled home's paper
 * stops by February next year, never while one does, and "could not judge"
 * when no home had paper to judge or a lookup failed.
 */
import { assert, describe, it } from "@effect/vitest"
import { PlainDate } from "@kliko/core"
import { readFileSync } from "node:fs"
import { PublicationWatch } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import { TestClock } from "effect/testing"
import * as Watches from "./watches.ts"

describe("Montferland watch", () => {
  it("judges a home by how far its paper runs in 2027", () => {
    assert.strictEqual(Watches.judge(["2026-12-19", "2027-01-23", "2027-02-27"]), "short")
    assert.strictEqual(Watches.judge(["2027-01-23", "2027-03-27"]), "full")
    assert.strictEqual(Watches.judge(["2026-12-19"]), "none")
  })

  it("judges 2027's paper whatever the date: after the year turns too, never 'next year'", () => {
    assert.strictEqual(Watches.PAPER_YEAR, 2027)
    // A home whose 2028 paper is listed is not judged by it: only 2027 decides.
    assert.strictEqual(Watches.judge(["2028-01-20", "2028-06-15"]), "none")
    assert.strictEqual(Watches.judge(["2027-01-23", "2027-02-27", "2028-06-15"]), "short")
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

describe("the watch under the clock, after the year turns", () => {
  const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))
  /** A home whose 2027 paper stops in February, as the afvalwijzer printed it on 17 December 2026. */
  const shortHome = ["2027-01-23", "2027-02-27"]
  /** As the live test reads it on `today`: the paper days from `readFrom(today)` on, judged in 2027. */
  const judgedOn = Effect.map(PlainDate.today(), (today) => {
    const from = Watches.readFrom(today)
    return { from, paper: Watches.judge(Arr.filter(shortHome, (day) => day >= from)) }
  })

  it.effect("in March 2027, a home whose paper stopped in February is still short: read from 1 January", () =>
    Effect.gen(function*() {
      yield* at("2027-03-15T10:00:00Z")
      assert.deepStrictEqual(yield* judgedOn, { from: "2027-01-01", paper: "short" })
      // Read from today instead, the same home would be "none": never judged, so never "not yet".
      const today = yield* PlainDate.today()
      assert.strictEqual(Watches.judge(Arr.filter(shortHome, (day) => day >= today)), "none")
    }))

  it.effect("judges 2027 under a clock in 2027 and in 2028, never the year the clock is in", () =>
    Effect.gen(function*() {
      const fullHome = ["2027-01-23", "2027-02-27", "2027-03-27", "2028-01-22"]
      yield* at("2027-01-02T10:00:00Z")
      const inJanuary = Watches.judge(fullHome)
      yield* at("2028-01-10T10:00:00Z")
      assert.deepStrictEqual([inJanuary, Watches.judge(fullHome)], ["full", "full"])
      assert.strictEqual(Watches.judge(["2028-01-22", "2028-06-24"]), "none", "2028's paper never answers for 2027")
    }))

  it.effect("reads from today before 2027 and after it", () =>
    Effect.gen(function*() {
      yield* at("2026-12-18T10:00:00Z")
      assert.strictEqual(Watches.readFrom(yield* PlainDate.today()), "2026-12-18")
      yield* at("2028-01-10T10:00:00Z")
      assert.strictEqual(Watches.readFrom(yield* PlainDate.today()), "2028-01-10")
    }))
})

describe("the live test's wiring of the paper watch", () => {
  // The live block can't run offline: pin its wiring, so reading from today, or judging the paper from the days shown
  // from today, cannot come back unseen (each brings back the March 2027 bug with every other test green).
  const source = readFileSync(new URL("./live.test.ts", import.meta.url), "utf8")

  it("asks Kliko from Watches.readFrom(today), never from today", () => {
    assert.include(source, "const listed = yield* Effect.result(calendar.pickups(at, { from: Watches.readFrom(today), to: end }))\n")
    assert.notInclude(source, "calendar.pickups(at, { from: today, to: end })")
  })

  it("judges the paper from every day read, not only the days shown from today", () => {
    assert.include(source, "tallies.paper.push(Watches.judge(Arr.map(Arr.filter(read, (d) => d.endsWith(\"|PAPER\")), (d) => d.slice(0, 10))))\n")
    assert.notInclude(source, "Arr.filter(shown, (d) => d.endsWith(\"|PAPER\"))")
  })
  it("reads every day Kliko listed into read, unfiltered by today", () => {
    assert.include(source, "    const read = Arr.dedupe(Arr.map(listed.success, (p) => `${p.date}|${PickupType.key(p.type)}`))\n")
  })
})
