/**
 * The Nissewaard watch's judgements: a home is published only with a regular
 * pickup after January 2027, whatever the date; the watch is due only when no
 * sampled home waits and nothing failed.
 */
import { assert, describe, it } from "@effect/vitest"
import { PublicationWatch } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import { Registry } from "../src/index.ts"
import * as Watches from "./watches.ts"

const day = (date: string, key = "GREEN") => ({ date, key })
const verdict = (homes: ReadonlyArray<Watches.Home>) => PublicationWatch.verdict(Watches.counts(Watches.tally(homes)))

describe("Nissewaard's watch: one home", () => {
  it("is published by a regular pickup after January of the year", () => {
    assert.strictEqual(Watches.judgeDays([day("2026-12-22"), day("2027-03-02", "PAPER")], 2027), "published")
    assert.strictEqual(Watches.judgeDays([day("2027-02-01")], 2027), "published")
  })

  it("waits with days through January only, or the Christmas-tree round alone", () => {
    assert.strictEqual(Watches.judgeDays([day("2026-12-22"), day("2027-01-09")], 2027), "waiting")
    assert.strictEqual(Watches.judgeDays([day("2027-01-12", "TREE"), day("2027-02-10", "TREE")], 2027), "waiting")
  })

  it("judges 2027 whatever the date: after the year turns, January's days still wait", () => {
    assert.strictEqual(Watches.NISSEWAARD_YEAR, 2027)
    assert.strictEqual(Watches.judgeDays([day("2027-01-05"), day("2027-01-19")], Watches.NISSEWAARD_YEAR), "waiting")
  })

  it("has no rounds without a regular pickup", () => {
    assert.strictEqual(Watches.judgeDays([], 2027), "noRounds")
  })
})

describe("Nissewaard's watch: the verdict", () => {
  it("is not yet while any home waits, however many are published", () => {
    assert.strictEqual(verdict(["published", "published", "published", "waiting"]), "notYet")
  })

  it("is due only when every judged home is published", () => {
    assert.strictEqual(verdict(["published", "published", "noRounds", "noData"]), "due")
  })

  it("a home that answered only on its second try is judged by that answer, and still listed as flaky", () => {
    const t = Watches.tally(["published", "waiting"], ["flaky:timeout: Reinis calendar: timeout"])
    assert.deepStrictEqual([t.tried, t.nextYear, t.thisYearOnly, t.flaky.length], [2, 1, 1, 1])
    const c = Watches.homeCounts(t)
    assert.deepStrictEqual([c.asked, c.published, c.notYet, c.unjudged], [2, 1, 1, 0], "the flaky home is counted once, by its answer")
  })

  it("a failed lookup is never due nor not yet; homes with nothing to judge judge nothing", () => {
    assert.strictEqual(verdict(["published", "published", "published", "failed:CollectorUnavailable"]), "unjudged")
    assert.strictEqual(verdict(["noRounds", "noData", "notFound"]), "unjudged")
    assert.strictEqual(verdict([]), "unjudged")
  })

  it("watches a municipality Reinis still leaves out, for the year its reason names", () => {
    assert.isTrue(Arr.some(Registry.registry.excluded, (e) => e.municipality.code === "1930" && e.reason.includes(`published ${Watches.NISSEWAARD_YEAR} for every`)))
    assert.isFalse(Arr.some(Registry.registry.served, (s) => s.municipality.code === "1930"))
  })
})

describe("Nissewaard's watch: a home with no data after the earliest end seen", () => {
  it("judges nothing before 10 January 2027, and waits from that day", () => {
    assert.strictEqual(Watches.NO_DATA_WAITS_FROM, "2027-01-10")
    assert.strictEqual(Watches.noData("2026-12-18"), "noData")
    assert.strictEqual(Watches.noData("2027-01-09"), "noData")
    assert.strictEqual(Watches.noData("2027-01-10"), "waiting")
    assert.strictEqual(Watches.noData("2027-02-15"), "waiting")
  })

  it("from 10 January, published homes beside one without data are never due", () => {
    assert.strictEqual(verdict(["published", "published", "published", Watches.noData("2027-01-12")]), "notYet")
    assert.strictEqual(verdict(["published", "published", "published", Watches.noData("2027-01-09")]), "due")
  })
})

describe("Nissewaard's watch: each home's counts, for the recheck's stop rule", () => {
  it("keeps the published homes when one home waits, so a recheck counts them toward its 30", () => {
    const published: Watches.Home = "published"
    const t = Watches.tally([...Arr.replicate(published, 28), "waiting", "noData"])
    const c = Watches.homeCounts(t)
    assert.deepStrictEqual([c.published, c.notYet, c.unjudged], [28, 1, 1], "homeCounts is each home's judgement, before everyHome")
    assert.strictEqual(c.published + c.notYet, 29)
    // The watch's own counts apply everyHome: a waiting home leaves the published ones unjudged.
    assert.deepStrictEqual([Watches.counts(t).published, Watches.counts(t).unjudged], [0, 29])
  })
})
