/**
 * The Montferland watch's judgement: "due" only once no sampled home's paper
 * stops by February next year, never while one does, and "could not judge"
 * when no home had paper to judge or a lookup failed.
 */
import { assert, describe, it } from "@effect/vitest"
import { PlainDate, Testing as CoreTesting } from "@kliko/core"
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

describe("the lighter watch before the expected publication", () => {
  const day = (iso: string) => PlainDate.PlainDate.make(iso)

  it("runs the full sample when asked for, and every night from 25 January 2027", () => {
    assert.isFalse(Watches.fullSampleOn(day("2026-12-24"), false))
    assert.isFalse(Watches.fullSampleOn(day("2027-01-24"), false))
    assert.isTrue(Watches.fullSampleOn(day("2026-12-28"), true), "a weekly night or a 30-home run before then asks the full sample")
    assert.isTrue(Watches.fullSampleOn(day("2027-01-25"), false))
    assert.isTrue(Watches.fullSampleOn(day("2027-03-01"), false))
  })

  it("compares March 2027, every stream, and nothing else", () => {
    assert.deepStrictEqual(
      Watches.inCheckMonth(["2027-02-27|PAPER", "2027-03-01|GREY", "2027-03-27|PAPER", "2027-04-24|PAPER", "2026-03-28|PAPER"]),
      ["2027-03-01|GREY", "2027-03-27|PAPER"]
    )
  })

  it("fails a home whose calendar Kliko stops reading after February, where the watch alone would say 'not yet'", () => {
    // The afvalwijzer has published the whole year; Kliko's reading stops in February.
    const kliko = ["2027-01-23|PAPER", "2027-02-27|PAPER", "2027-02-02|GREY"]
    const site = ["2027-03-02|GREY", "2027-03-27|PAPER"]
    assert.strictEqual(Watches.judge(Arr.map(Arr.filter(kliko, (d) => d.endsWith("|PAPER")), (d) => d.slice(0, 10))), "short")
    assert.notStrictEqual(CoreTesting.compareDays(site, Watches.inCheckMonth(kliko)), "same")
    // Read in full, the same home is the same as the month view.
    assert.strictEqual(CoreTesting.compareDays(site, Watches.inCheckMonth([...kliko, ...site])), "same")
  })
})

describe("the live test's wiring of the lighter watch", () => {
  const source = readFileSync(new URL("./live.test.ts", import.meta.url), "utf8")

  it("gates both the main sample and the units on fullSampleOn, asked for on weekly nights and at admission size", () => {
    assert.strictEqual(source.split("if (pending && !Watches.fullSampleOn(yield* PlainDate.today(), FULL_ASKED)) {").length - 1, 2)
    // Skipped, never passed, so a check the full sample failed stays open on lighter nights.
    assert.strictEqual(source.split("return yield* Effect.sync(() => ctx.skip(LIGHTER_NIGHT))").length - 1, 2)
    // The lighter watch has a test name of its own, and runs only when the full sample does not.
    assert.include(source, '"$collector: $municipality.name, lighter paper watch"')
    assert.include(source, "if (Watches.fullSampleOn(yield* PlainDate.today(), FULL_ASKED)) {\n        return yield* Effect.sync(() => ctx.skip(")
    // An admission run at 30 homes always gets the full sample, whatever the date.
    assert.include(source, "const FULL_ASKED = process.env[\"KLIKO_LIVE_WEEKLY\"] === \"1\" || Number(process.env[\"KLIKO_LIVE_SAMPLES\"] ?? \"4\") >= LiveSample.RECHECK_HOMES\n")
  })

  it("compares each lighter home with the month view of CHECK_MONTH, and fails the night on a difference", () => {
    assert.include(source, "const site = yield* siteDays(s.input, [Watches.CHECK_MONTH])\n")
    assert.include(source, "const march = CoreTesting.compareDays(site, Watches.inCheckMonth(days))\n")
    assert.include(source, "watchFaithful(light)\n")
  })

})

describe("the lighter watch's leftovers", () => {
  const clean: Watches.Lighter = { failed: [], differentDays: [], elsewhere: 0, oracleFindsKlikoMisses: 0, noDaysSiteHas: 0, unknownTypes: [] }

  it("reads all of 2027, never only its first months", () => {
    assert.deepStrictEqual(Watches.PAPER_RANGE, { from: "2027-01-01", to: "2027-12-31" })
  })

  it("breaks on each rule alone, and holds when none is broken", () => {
    assert.deepStrictEqual(Watches.lighterBroken(clean, []), [])
    assert.strictEqual(Watches.lighterBroken({ ...clean, failed: ["failed:x"] }, []).length, 1)
    assert.strictEqual(Watches.lighterBroken({ ...clean, differentDays: ["differs:1 missing, 0 extra"] }, []).length, 1)
    assert.strictEqual(Watches.lighterBroken({ ...clean, elsewhere: 1 }, []).length, 1)
    assert.strictEqual(Watches.lighterBroken({ ...clean, oracleFindsKlikoMisses: 1 }, []).length, 1)
    assert.strictEqual(Watches.lighterBroken({ ...clean, noDaysSiteHas: 1 }, []).length, 1)
    assert.strictEqual(Watches.lighterBroken({ ...clean, unknownTypes: ["Glas"] }, []).length, 1)
    assert.deepStrictEqual(Watches.lighterBroken({ ...clean, unknownTypes: ["Glas"] }, ["Glas"]), [], "a known unmapped name passes")
  })

  const source = readFileSync(new URL("./live.test.ts", import.meta.url), "utf8")

  it("reads 2027 through PAPER_RANGE in the lighter watch and the recheck, and nowhere by hand", () => {
    assert.strictEqual(source.split("calendar.pickups(at, Watches.PAPER_RANGE)").length - 1, 2)
    assert.notInclude(source, "PlainDate.firstOfYear(Watches.PAPER_YEAR)")
    assert.notInclude(source, "PlainDate.lastOfYear(Watches.PAPER_YEAR)")
  })

  it("judges each lighter night with lighterBroken", () => {
    assert.include(source, "assert.deepStrictEqual(Watches.lighterBroken(tally, KNOWN_UNMAPPED), [], \"every rule of the lighter watch holds\")")
  })
})
