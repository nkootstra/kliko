/**
 * Tynaarlo's two rules in the live test (`tynaarlo.ts`), offline: pages whose heading names no town and which have
 * no calendar are set apart in Tynaarlo only and bounded at 3 in 30, and no Tynaarlo home's paper may stop.
 */
import { assert, describe, it } from "@effect/vitest"
import { readFileSync } from "node:fs"
import { Address, PickupType, PlainDate } from "@kliko/core"
import { LiveOutcome } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { MijnAfvalwijzer, Registry, Testing, toCollector } from "../src/index.ts"
import * as Tynaarlo from "./tynaarlo.ts"

const tynaarlo = Arr.findFirst(Registry.entries, (e) => e.id === "tynaarlo")
const day = (date: string, type: PickupType.KnownPickupTypeKey) => ({ date: PlainDate.PlainDate.make(date), type: PickupType.fromKey(type) })
const today = PlainDate.PlainDate.make("2026-12-24")

describe("Tynaarlo: pages whose heading names no town and which have no calendar", () => {
  it.effect("answer a lasting 'cannot read' with the issue the live test sets apart, never 'not found'", () =>
    Effect.gen(function*() {
      assert.isTrue(tynaarlo._tag === "Some", "Tynaarlo is an entry of its own")
      if (tynaarlo._tag !== "Some") return
      const sdk = yield* MijnAfvalwijzer
      const collector = toCollector(tynaarlo.value, sdk.forEntry(tynaarlo.value), sdk.register)
      const query = yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: 7 }))
      const error = yield* Effect.flip(collector.findAddresses(query))
      assert.strictEqual(error._tag, "CollectorUnavailable")
      if (error._tag !== "CollectorUnavailable") return
      assert.isFalse(error.transient, "lasting: asking again will not help")
      assert.strictEqual(error.reason, "unreadable")
      assert.strictEqual(error.collector, "Gemeente Tynaarlo")
      assert.strictEqual(error.issue, `(root): ${Tynaarlo.NO_TOWN_ISSUE}`)
      assert.isTrue(Tynaarlo.isNoTownPage(LiveOutcome.failed(error)))
    }).pipe(Effect.provide(MijnAfvalwijzer.layerTest({ "/nl/0000ZZ/7/": { street: "Teststraat", town: "", entries: [] } }))))

  const unreadable = (page: Testing.FakePage) =>
    Effect.gen(function*() {
      assert.isTrue(tynaarlo._tag === "Some", "Tynaarlo is an entry of its own")
      if (tynaarlo._tag !== "Some") return yield* Effect.die("no Tynaarlo entry")
      const sdk = yield* MijnAfvalwijzer
      const collector = toCollector(tynaarlo.value, sdk.forEntry(tynaarlo.value), sdk.register)
      const query = yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: 7 }))
      const error = yield* Effect.flip(collector.findAddresses(query))
      assert.strictEqual(error._tag, "CollectorUnavailable", "never not found, never an address with no pickups")
      if (error._tag !== "CollectorUnavailable") return yield* Effect.die("not unavailable")
      assert.isFalse(error.transient, "lasting: asking again will not help")
      assert.strictEqual(error.reason, "unreadable")
      return LiveOutcome.failed(error)
    }).pipe(Effect.provide(MijnAfvalwijzer.layerTest({ "/nl/0000ZZ/7/": page })))
  const days = Testing.defaultEntries

  it.effect("a heading with only the house number and postcode and no day: a lasting 'cannot read', set apart", () =>
    Effect.gen(function*() {
      const outcome = yield* unreadable({ street: "", town: "", entries: [] })
      assert.include(outcome, Tynaarlo.NO_STREET_ISSUE)
      assert.isTrue(Tynaarlo.isNoTownPage(outcome))
    }))

  it.effect("only the house number and postcode with days, and any other heading, still fail: never set apart", () =>
    Effect.gen(function*() {
      const bareWithDays = yield* unreadable({ street: "", town: "", entries: days })
      assert.include(bareWithDays, "the page heading names no street and no town")
      assert.isFalse(Tynaarlo.isNoTownPage(bareWithDays), "a page with only number and postcode but with days")
      // A town but no street: another heading form, which the exception does not name.
      const odd = yield* unreadable({ street: "", town: "TESTDORP", entries: [] })
      assert.include(odd, "the page heading is not in the expected form")
      assert.isFalse(Tynaarlo.isNoTownPage(odd), "a heading with a town but no street")
    }))

  it("both forms count under the one bound: 6 in 60 passes, 7 fails, however they mix", () => {
    const noTown = `failed:unreadable: unreadable page; issue: (root): ${Tynaarlo.NO_TOWN_ISSUE}`
    const noStreet = `failed:unreadable: unreadable page; issue: (root): ${Tynaarlo.NO_STREET_ISSUE}`
    const six = Tynaarlo.splitFailed("1730", [noTown, noTown, noStreet, noStreet, noStreet, noStreet])
    assert.deepStrictEqual(six, { failed: [], noTownPages: 6 })
    assert.isTrue(Tynaarlo.noTownWithin(six.noTownPages, 60))
    const seven = Tynaarlo.splitFailed("1730", [noTown, noTown, noTown, noStreet, noStreet, noStreet, noStreet])
    assert.isFalse(Tynaarlo.noTownWithin(seven.noTownPages, 60))
    assert.throws(() => Tynaarlo.check({ tried: 60, noTownPages: seven.noTownPages, stoppedTypes: {} }, "1730"), /look at it: 7 of 60/)
    // Elsewhere neither form is set apart.
    assert.deepStrictEqual(Tynaarlo.splitFailed("1680", [noStreet]), { failed: [noStreet], noTownPages: 0 })
  })

  it("are set apart in Tynaarlo only; elsewhere such a page still fails the municipality", () => {
    const page = `failed:unreadable: unreadable page; issue: (root): ${Tynaarlo.NO_TOWN_ISSUE}`
    const other = "failed:timeout: findAddresses: timeout"
    assert.deepStrictEqual(Tynaarlo.splitFailed("1730", [page, other, page]), { failed: [other], noTownPages: 2 })
    assert.deepStrictEqual(Tynaarlo.splitFailed("1680", [page, other]), { failed: [page, other], noTownPages: 0 })
  })

  it("may be at most 3 in 30 (6 in 60, 1 in the nightly six): one more fails with 'look at it'", () => {
    assert.deepStrictEqual([Tynaarlo.noTownWithin(3, 30), Tynaarlo.noTownWithin(4, 30)], [true, false])
    assert.deepStrictEqual([Tynaarlo.noTownWithin(6, 60), Tynaarlo.noTownWithin(7, 60)], [true, false])
    assert.deepStrictEqual([Tynaarlo.noTownWithin(1, 6), Tynaarlo.noTownWithin(2, 6)], [true, false])
  })
})

describe("Tynaarlo: paper", () => {
  it("counts each home's paper by year", () => {
    const shapes = [
      Tynaarlo.paperShape([day("2026-12-12", "PAPER"), day("2027-01-16", "PAPER"), day("2027-02-01", "GREY")], today),
      Tynaarlo.paperShape([day("2026-12-09", "PAPER"), day("2027-03-01", "GREY")], today),
      Tynaarlo.paperShape([day("2027-01-21", "PAPER")], today),
      Tynaarlo.paperShape([day("2027-01-05", "GREY")], today)
    ]
    assert.deepStrictEqual(shapes, ["bothYears", "thisYearOnly", "nextYearOnly", "none"])
    assert.deepStrictEqual(Tynaarlo.countPaper(shapes), { paperBothYears: 1, paperThisYearOnly: 1, paperNextYearOnly: 1, paperNone: 1 })
    assert.deepStrictEqual(Tynaarlo.countPaper([]), { paperBothYears: 0, paperThisYearOnly: 0, paperNextYearOnly: 0, paperNone: 0 })
  })

  it("fails Tynaarlo on any home whose paper stops, and leaves other municipalities to their own rules", () => {
    assert.strictEqual(Tynaarlo.paperStopped("1730", { PAPER: 1, GREEN: 2 }), 1)
    assert.strictEqual(Tynaarlo.paperStopped("1730", { GREEN: 2 }), 0)
    assert.strictEqual(Tynaarlo.paperStopped("1680", { PAPER: 4 }), 0)
  })
})

describe("Tynaarlo: the live test's check", () => {
  const clean = { tried: 30, noTownPages: 3, stoppedTypes: { GREEN: 1 } }
  it("passes a clean Tynaarlo tally and fails one more page, or one stopped paper, with its own message", () => {
    Tynaarlo.check(clean, "1730")
    assert.throws(() => Tynaarlo.check({ ...clean, noTownPages: 4 }, "1730"), /look at it: 4 of 30/)
    assert.throws(() => Tynaarlo.check({ ...clean, stoppedTypes: { PAPER: 1 } }, "1730"), /no Tynaarlo home's paper stops/)
  })

  it("elsewhere sets no page apart and leaves paper to the other rules", () => {
    Tynaarlo.check({ tried: 30, noTownPages: 0, stoppedTypes: { PAPER: 1 } }, "1680")
  })
})

describe("Tynaarlo: the live test runs the check", () => {
  // live.test.ts runs only with KLIKO_LIVE=1, so its source is read: `strict` must call the check on every tally.
  it("calls Tynaarlo.check(tally, code) in strict, and passes every municipality's code to strict", () => {
    const source = readFileSync(new URL("./live.test.ts", import.meta.url), "utf8").replace(/\s+/g, " ")
    const strict = source.slice(source.indexOf("const strict = "), source.indexOf("describe.skipIf"))
    assert.include(strict, "Tynaarlo.check(tally, code)")
    assert.strictEqual(source.match(/strict\((tally|recheck), partial, municipality\.code\)/g)?.length, 2)
  })
})
