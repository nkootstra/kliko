/**
 * The live oracle's reading of the calendar (test/oracle.ts), offline: the page's days and the bins on each day, read
 * without the SDK, compared with what Kliko shows. Green for the SDK as it is; red when a bin is read as another,
 * left out, dropped on a day it shares with another bin, or moved by a day. The dates-only comparison misses the
 * first three.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PlainDate, Testing as CoreTesting } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import { KNOWN_UNMAPPED, normalise, notInTable, pageDays, pageEntries, typesVerdict, verdictOf } from "./oracle.ts"
import { typedDays, unknownPairs } from "./unknownPairs.ts"
import { MijnAfvalwijzer, Registry, Testing } from "../src/index.ts"

const PATH = "/nl/0000ZZ/1/"
const page: Testing.FakePage = {
  street: "Teststraat",
  town: "TESTDORP",
  entries: [
    { date: "2027-01-05", code: "restafval", label: "Restafval" },
    { date: "2027-01-05", code: "gft", label: "GFT-E" }, // shares its day with the residual waste
    { date: "2027-01-07", code: "papier", label: "  Oud Papier &amp;  karton " }, // case, spacing and an entity
    { date: "2027-01-09", code: "kcalocatie", label: "KCA / gemeentewerf" }, // a depot: no collection
    { date: "2027-01-12", code: "gft", label: "GFT-E" },
    { date: "2027-01-12", code: "kerstbomen", label: "Kerstbomen" },
    { date: "2027-01-14", code: "pmd", label: "Plastic, Metalen en Drankkartons" },
    { date: "2027-01-14", code: "grofvuil", label: "Grofvuil" }, // left as "check with your collector" on purpose
    { date: "2027-01-19", code: "restafval", label: "Restafval" },
    { date: "2027-01-21", code: "restafval", label: "Restafval en luiers" } // a label nobody reviewed
  ]
}
const html = Testing.renderPage(PATH, page)
const FROM = "2027-01-01"
const TO = "2027-01-31"
const entry = Arr.headNonEmpty(Registry.entries)

/** What Kliko shows for the page, through the real SDK over the in-memory site: `date|key` and its days. */
const kliko = Effect.gen(function*() {
  const api = (yield* MijnAfvalwijzer).forEntry(entry)
  const schedules = yield* api.schedules({
    addressId: Address.AddressId.make(PATH),
    from: PlainDate.PlainDate.make(FROM),
    to: PlainDate.PlainDate.make(TO)
  })
  return Arr.flatMap(schedules, (s) => Arr.map(s.dates, (date) => ({ date, type: s.type })))
}).pipe(Effect.provide(MijnAfvalwijzer.layerTest({ [PATH]: page })))

const published = pageEntries(html, FROM, TO)
const days = (typed: ReadonlyArray<string>) => Arr.dedupe(Arr.sort(Arr.map(typed, (t) => t.slice(0, 10)), Order.String))

/** Both checks the live test makes for a home: its days, and its bins on each day. */
const verdicts = (typed: ReadonlyArray<string>, shownDays: ReadonlyArray<string> = days(typed)) => ({
  days: CoreTesting.compareDays(pageDays(published), shownDays),
  types: typesVerdict(published, typed)
})

describe("live oracle: the page's days and bins", () => {
  it("reads every dated entry from the page alone, decoded, each once though the page shows it twice", () => {
    assert.strictEqual(published.length, page.entries.length)
    assert.isTrue(Arr.some(published, (e) => e.date === "2027-01-07" && normalise(e.label) === "oud papier & karton"))
    assert.deepStrictEqual(pageDays(published), ["2027-01-05", "2027-01-07", "2027-01-12", "2027-01-14", "2027-01-19", "2027-01-21"])
  })

  it("judges labels by their words, whatever the case, spacing and entities", () => {
    assert.deepStrictEqual(verdictOf("gft", "GFT-E"), { bin: "GREEN" })
    assert.deepStrictEqual(verdictOf("gft", "  groente, FRUIT,  tuinafval en etensresten"), { bin: "GREEN" })
    assert.deepStrictEqual(verdictOf("papier", "Papier &amp; karton"), { bin: "PAPER" })
    assert.deepStrictEqual(verdictOf("takken", "Takken"), { bin: "BRANCHES" })
    assert.deepStrictEqual(verdictOf("takken", "KCA Wagen"), { bin: "MOBILE_DROP_OFF" })
    assert.strictEqual(verdictOf("takken", "Tuinafval"), "check")
    assert.strictEqual(verdictOf("kcalocatie", "anything"), "skip")
    assert.strictEqual(verdictOf("tuinafval", "Tuinafval / brengen"), "skip")
    assert.strictEqual(verdictOf("restafval", "Restafval en luiers"), undefined)
    assert.isTrue(Arr.every(KNOWN_UNMAPPED, (pair) => {
      const [code = "", label = ""] = pair.split("|")
      return verdictOf(code, label) === "check"
    }), "every pair left unmapped on purpose is 'check with your collector'")
  })

  it("names the labels it cannot read; their days are still compared", () => {
    assert.deepStrictEqual(notInTable(published), ["restafval|Restafval en luiers"])
    assert.include(pageDays(published), "2027-01-21")
  })

  it.effect("the SDK's own report of unmapped pairs names that label too, and the pair left unmapped on purpose", () =>
    Effect.gen(function*() {
      const pairs = yield* unknownPairs(entry, html)
      assert.include(pairs, "restafval|Restafval en luiers")
      assert.include(pairs, "grofvuil|Grofvuil")
    }))

  it.effect("Kliko shows the page's days under the page's bins", () =>
    Effect.gen(function*() {
      const pickups = yield* kliko
      const shown = Arr.dedupe(Arr.sort(Arr.map(pickups, (p) => p.date), Order.String))
      assert.deepStrictEqual(verdicts(typedDays(pickups), shown), { days: "same", types: "same" })
    }))
})

describe("live oracle: each fault turns red", () => {
  const good = [
    "2027-01-05|GREY",
    "2027-01-05|GREEN",
    "2027-01-07|PAPER",
    "2027-01-12|GREEN",
    "2027-01-12|TREE",
    "2027-01-14|PACKAGES",
    "2027-01-19|GREY"
  ]
  // Kliko's "Grofvuil" and "Restafval en luiers" are "check with your collector": in its days, never in its bins.
  const withUnknown = (typed: ReadonlyArray<string>) => Arr.appendAll(days(typed), ["2027-01-14", "2027-01-21"])
  const check = (typed: ReadonlyArray<string>) => verdicts(typed, Arr.dedupe(Arr.sort(withUnknown(typed), Order.String)))

  it("the SDK's answer, written out, is green", () => {
    assert.deepStrictEqual(check(good), { days: "same", types: "same" })
  })

  it("GFT-E read as residual waste", () => {
    const fault = Arr.map(good, (t) => t.replace("|GREEN", "|GREY"))
    assert.deepStrictEqual(check(fault), { days: "same", types: "differs:2 missing, 1 extra" })
  })

  it("GFT-E left out as no collection", () => {
    const fault = Arr.filter(good, (t) => !t.endsWith("|GREEN"))
    assert.deepStrictEqual(check(fault), { days: "same", types: "differs:2 missing, 0 extra" })
  })

  it("a regular bin dropped on a day it shares with another", () => {
    const fault = Arr.filter(good, (t) => t !== "2027-01-05|GREY")
    assert.deepStrictEqual(check(fault), { days: "same", types: "differs:1 missing, 0 extra" })
  })

  it("a date moved by a day", () => {
    const fault = Arr.map(good, (t) => t === "2027-01-19|GREY" ? "2027-01-20|GREY" : t)
    assert.deepStrictEqual(check(fault), { days: "differs:1 missing, 1 extra", types: "differs:1 missing, 1 extra" })
  })

  it("a bin on a day the page shows only a label it cannot read is tolerated once, never twice", () => {
    assert.strictEqual(typesVerdict(published, Arr.append(good, "2027-01-21|GREY")), "same")
    assert.strictEqual(typesVerdict(published, Arr.appendAll(good, ["2027-01-21|GREY", "2027-01-21|PAPER"])), "differs:0 missing, 1 extra")
  })
})

describe("live oracle: a 'check with your collector' label hides no bin", () => {
  const day = (code: string, label: string): Testing.FakePage => ({
    street: "Teststraat",
    town: "TESTDORP",
    entries: [
      { date: "2027-01-05", code: "restafval", label: "Restafval" },
      { date: "2027-01-05", code, label }, // shares its day with the residual waste
      { date: "2027-01-12", code: "gft", label: "GFT-E" },
      { date: "2027-01-12", code, label }
    ]
  })
  const byId = (id: string) => Arr.findFirst(Registry.entries, (e) => e.id === id)
  const byCode = (code: string) => Arr.findFirst(Registry.entries, (e) => Arr.some(e.served, (m) => m.code === code))
  // Each municipality's own label, through its own registry entry and the real SDK: the bins on every day must agree.
  const cases = [
    ["Zoeterwoude's chemical waste (a drop-off by its own rule)", byId("zoeterwoude"), "kca", "Klein chemisch afval"],
    ["Oldambt's returnable goods (put out, under the collector's word)", byId("oldambt"), "dhm", "Retourstoffen"],
    ["Horst aan de Maas's kitchen waste (put out, under the collector's word)", byId("horstaandemaas"), "keukenafval", "Keukenafval"],
    ["Westerkwartier's Milieuboer (a drop-off truck)", byCode("1969"), "milieubus", "Milieuboer"]
  ] as const

  for (const [name, found, code, label] of cases) {
    it.effect(name, () =>
      Effect.gen(function*() {
        const entry = Option.getOrThrow(found)
        const fake = day(code, label)
        const api = (yield* MijnAfvalwijzer).forEntry(entry)
        const schedules = yield* api.schedules({
          addressId: Address.AddressId.make(PATH),
          from: PlainDate.PlainDate.make(FROM),
          to: PlainDate.PlainDate.make(TO)
        })
        const pickups = Arr.flatMap(schedules, (s) => Arr.map(s.dates, (date) => ({ date, type: s.type })))
        const entries = pageEntries(Testing.renderPage(PATH, fake), FROM, TO)
        assert.deepStrictEqual(notInTable(entries), [])
        assert.strictEqual(typesVerdict(entries, typedDays(pickups)), "same")
      }).pipe(Effect.provide(MijnAfvalwijzer.layerTest({ [PATH]: day(code, label) }))))
  }

  const page = (code: string, label: string) => pageEntries(Testing.renderPage(PATH, day(code, label)), FROM, TO)
  const regular = ["2027-01-05|GREY", "2027-01-12|GREEN"]

  it("a 'check' label shown as a bin is red, whatever the bin", () => {
    for (const [code, label] of [["dhm", "Retourstoffen"], ["keukenafval", "Keukenafval"], ["grofvuil", "Grofvuil"]] as const) {
      for (const bin of ["PAPER", "GREEN", "MOBILE_DROP_OFF"]) {
        assert.notStrictEqual(typesVerdict(page(code, label), [...regular, `2027-01-05|${bin}`]), "same", `${label} as ${bin}`)
      }
    }
  })

  it("Zoeterwoude's chemical waste may be a drop-off, and nothing else", () => {
    const kca = page("kca", "Klein chemisch afval")
    assert.strictEqual(typesVerdict(kca, [...regular, "2027-01-05|MOBILE_DROP_OFF", "2027-01-12|MOBILE_DROP_OFF"]), "same")
    assert.strictEqual(typesVerdict(kca, [...regular, "2027-01-05|PAPER"]), "differs:0 missing, 1 extra")
    assert.strictEqual(typesVerdict(kca, [...regular, "2027-01-05|MOBILE_DROP_OFF", "2027-01-05|PAPER"]), "differs:0 missing, 1 extra")
  })

  it("Milieuboer is a drop-off: shown as residual waste it is red", () => {
    assert.deepStrictEqual(verdictOf("milieubus", "Milieuboer"), { bin: "MOBILE_DROP_OFF" })
    const truck = page("milieubus", "Milieuboer")
    assert.strictEqual(typesVerdict(truck, [...regular, "2027-01-05|MOBILE_DROP_OFF", "2027-01-12|MOBILE_DROP_OFF"]), "same")
    assert.strictEqual(typesVerdict(truck, [...regular, "2027-01-12|GREY"]), "differs:2 missing, 1 extra")
  })
})

describe("live oracle: a label that names a bin but is something else is not typed", () => {
  const notTyped = [
    "Plastic op afroep",
    "Plastic afval brengen",
    "Plastic inzameling vervalt",
    "Plastic folie (milieustraat)",
    "Groente-, fruit- en tuinafval / brengen",
    "Groente, fruit en tuinafval op afroep",
    "Geen inzameling groente, fruit en tuinafval",
    "Geen inzameling restafval",
    "Papier op afroep",
    "Grof plastic",
    "Plastic, grof",
    "Plastic KCA",
    "Groente, fruit en tuinafval depot"
  ]
  for (const label of notTyped) {
    it(label, () => {
      assert.strictEqual(verdictOf("x", label), undefined)
    })
  }

  it("the published spellings of the regular bins are still read", () => {
    assert.deepStrictEqual(verdictOf("gft", "Groente-, fruit- en etensresten + tuinafval"), { bin: "GREEN" })
    assert.deepStrictEqual(verdictOf("gkbp", "Plastic, Metaal (blik) en Drankkarton"), { bin: "PACKAGES" })
    assert.deepStrictEqual(verdictOf("plastic", "Plastic-, metalen- en drinkpakken"), { bin: "PACKAGES" })
    assert.deepStrictEqual(verdictOf("pmd", "PMD zak"), { bin: "PACKAGES" })
    assert.deepStrictEqual(verdictOf("plastic", "Plastic verpakkingsafval, blik en drinkpakken"), { bin: "PACKAGES" })
  })
})
