/**
 * `Entry.uncarried` over the real SDK and Calendar, with a fixture entry (no registry entry declares one yet), and
 * the live test's rule that a declared type never shows up at a sampled home.
 */
import { assert, describe, it } from "@effect/vitest"
import { Calendar, PickupType, PlainDate, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { TestClock } from "effect/testing"
import { readFileSync } from "node:fs"
import { MijnAfvalwijzer, Registry, Testing, toCollector } from "../src/index.ts"
import * as Uncarried from "./uncarried.ts"

const NOTE = "Local clubs collect paper in Testgemeente. Kliko does not know their days."
const [first] = Registry.entries
const plain: Registry.Entry = { ...first, id: "fixture", name: "Gemeente Testgemeente", served: [CoreTesting.testMunicipality], excluded: [] }
const fixture: Registry.Entry = { ...plain, uncarried: [{ municipality: CoreTesting.testMunicipality, types: ["PAPER"], note: NOTE }] }
const site: Testing.FakeSite = {
  "/nl/0000ZZ/1/": { street: "Teststraat", town: "TESTDORP", entries: Arr.filter(Testing.defaultEntries, (e) => e.code !== "papier") },
  "/nl/0000ZZ/4/": { street: "Teststraat", town: "TESTDORP", entries: Testing.defaultEntries }
}
const stack = (entry: Registry.Entry) =>
  Calendar.layer(Effect.map(Effect.service(MijnAfvalwijzer), (sdk) => [toCollector(entry, sdk.forEntry(entry), sdk.register)] as const)).pipe(
    Layer.provide(MijnAfvalwijzer.layerTest(site)),
    Layer.provide(ResponseCache.layerNone),
    Layer.provide(CoreTesting.layerLocator())
  )
const notesAt = (houseNumber: number) =>
  Effect.gen(function*() {
    yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-24T08:00:00Z")))
    const calendar = yield* Calendar.Calendar
    const home = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber })
    const range = { from: PlainDate.PlainDate.make("2027-01-04"), to: PlainDate.PlainDate.make("2027-01-31") }
    return { lookup: yield* calendar.uncarried(home), answer: (yield* calendar.answer(home, range)).uncarried }
  })

describe("MijnAfvalwijzer: collections an entry's calendar does not carry", () => {
  it("Tynaarlo alone declares one: its paper, collected by local clubs", () => {
    const declaring = Arr.filter(Registry.entries, (e) => e.uncarried !== undefined)
    assert.deepStrictEqual(Arr.map(declaring, (e) => [e.id, Arr.flatMap(e.uncarried ?? [], (u) => [u.municipality.code, ...u.types])]), [["tynaarlo", ["1730", "PAPER"]]])
  })

  it.effect("a fixture entry's note goes with a home without paper days, never with one that has them", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* notesAt(1), { lookup: [NOTE], answer: [NOTE] })
      assert.deepStrictEqual(yield* notesAt(4), { lookup: [], answer: [] })
    }).pipe(Effect.provide(stack(fixture))))

  it.effect("the same entry without the declaration has no note", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* notesAt(1), { lookup: [], answer: [] })
    }).pipe(Effect.provide(stack(plain))))
})

describe("MijnAfvalwijzer live test: a declared type never shows up", () => {
  const day = (date: string, type: PickupType.KnownPickupTypeKey) => ({ date: PlainDate.PlainDate.make(date), type: PickupType.fromKey(type) })

  it("names a declared type a home's days hold, and fails the check on one such home", () => {
    assert.deepStrictEqual(Uncarried.shownTypes(fixture, [day("2027-01-06", "PAPER"), day("2027-01-08", "GREY")]), ["PAPER"])
    assert.deepStrictEqual(Uncarried.shownTypes(fixture, [day("2027-01-08", "GREY")]), [])
    assert.deepStrictEqual(Uncarried.shownTypes(first, [day("2027-01-06", "PAPER")]), [], "nothing declared")
    Uncarried.check({ uncarriedShown: 0 })
    assert.throws(() => Uncarried.check({ uncarriedShown: 1 }), /declaration \(uncarried\) is out of date/)
  })

  it("strict runs the check, and every sampled home is counted", () => {
    // live.test.ts runs only with KLIKO_LIVE=1, so its source is read.
    const source = readFileSync(new URL("./live.test.ts", import.meta.url), "utf8").replace(/\s+/g, " ")
    const strict = source.slice(source.indexOf("const strict = "), source.indexOf("describe.skipIf"))
    assert.include(strict, "Uncarried.check(tally)")
    // Counted after the page is read again (the last step that can fail), so a retried home counts once: in the
    // sampling the live test runs (`liveClassify.ts`).
    const sampling = readFileSync(new URL("./liveClassify.ts", import.meta.url), "utf8").replace(/\s+/g, " ")
    const counted = sampling.indexOf("uncarriedShown.push(Uncarried.shownTypes(deployment, all))")
    assert.isAbove(counted, sampling.indexOf("fidelity.push(CoreTesting.compareDays("))
    assert.include(sampling, "uncarriedShown: Arr.filter(uncarriedShown, Arr.isReadonlyArrayNonEmpty).length")
  })
})
