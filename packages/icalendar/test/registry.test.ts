/**
 * The registry and name tables are consistent: no municipality twice, ids
 * unique, the coverage list in step, a source for every served entry and none
 * for a left-out one, every put-out rule on a name that is a collection at the
 * door and quoted from Borsele's own text, and the paths build the URLs the
 * site's own links use.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import { Coverage, Page, Registry } from "../src/index.ts"

const served = Arr.flatMap(Registry.entries, (e) => Arr.map(e.served, (m) => m.code))
const entry = (id: string) => Option.getOrThrow(Arr.findFirst(Registry.entries, (e) => e.id === id))

describe("registry", () => {
  it("serves Borsele and Goes, lists each collector id once, and never serves what it excludes", () => {
    assert.deepStrictEqual(served, ["0654", "0664"])
    const ids = Arr.map(Registry.entries, (e) => e.id)
    assert.deepStrictEqual(ids, Arr.dedupe(ids))
    const excluded = Arr.flatMap(Registry.entries, (e) => Arr.map(e.excluded, (x) => x.municipality.code))
    assert.deepStrictEqual(Arr.intersection(served, excluded), [])
  })

  it("is the coverage list, entry for entry", () => {
    assert.deepStrictEqual(
      Arr.map(Coverage.entries, (e) => [e.platform, e.name, e.served.length, e.excluded.length]),
      [
        ["iCalendar", "Gemeente Borsele", 1, 0],
        ["iCalendar", "Gemeente Goes", 1, 0],
        ["iCalendar", "Gemeente Edam-Volendam", 0, 1]
      ]
    )
  })

  it("gives every serving entry a source, and none to an entry that only says why it is left out", () => {
    for (const e of Registry.entries) assert.strictEqual(e.source !== null, e.served.length > 0, e.id)
  })

  it("keys names in lowercase, puts a rule only on a name it maps to a collection at the door, and quotes Borsele's own rule", () => {
    for (const e of Registry.entries) {
      for (const name of Record.keys(e.labels)) assert.strictEqual(name, name.trim().toLowerCase())
      for (const name of Record.keys(e.putOut)) {
        const rule = e.labels[name]
        assert.isTrue(rule !== undefined && rule !== "SKIP", `${e.id}: ${name}`)
      }
    }
    assert.deepStrictEqual(
      Arr.dedupe(Arr.map(Record.values(entry("borsele").putOut), (p) => JSON.stringify(p))),
      [JSON.stringify({ from: "SameDay", instruction: "Zet uw container altijd uiterlijk om 07.30 uur buiten!" })]
    )
  })

  it("quotes Goes's own rule: the evening before from 22.00, for its three containers, none for the Christmas tree", () => {
    const goes = entry("goes")
    assert.deepStrictEqual(Record.keys(goes.putOut), ["groene container", "grijze container", "papierinzameling"])
    for (const rule of Record.values(goes.putOut)) {
      assert.deepStrictEqual([rule.from, rule.earliest], ["EveningBefore", "22:00"])
      assert.include(rule.instruction, "op zijn vroegst de avond voor de dag van lediging aanbieden, vanaf 22.00 uur")
    }
    assert.strictEqual(goes.labels["kerstboom"], "TREE")
  })

  it("records an earliest time only where the municipality's own text states it", () => {
    for (const e of Registry.entries) {
      for (const rule of Record.values(e.putOut)) {
        if (rule.earliest !== undefined) assert.include(rule.instruction, rule.earliest.replace(":", "."), e.id)
      }
    }
  })

  it("credits the municipality on every entry", () => {
    for (const e of Registry.entries) assert.include(e.attribution, e.name)
  })
})

describe("Borsele's paths", () => {
  const source = Option.getOrThrow(Option.fromNullishOr(entry("borsele").source))
  const key = { postCode: "0000ZZ", houseNumber: "12", houseLetter: "A", addition: "" }

  it("build the page and file URLs the site's own links use", () => {
    assert.strictEqual(Page.pagePath(source, key), "/afval/afvalkalender/0000ZZ/12A")
    assert.strictEqual(Page.icsPath(source, key, 2027), "/afval/afvalkalender/2027/0000ZZ-12A.ics")
  })

  it.effect("read from a page exactly the years it links a file for this address", () =>
    Effect.gen(function*() {
    const html = [
      `<a href="/afval/afvalkalender/2026/0000ZZ-12A.pdf">PDF</a>`,
      `<a href="/afval/afvalkalender/2026/0000ZZ-12A.ics">iCal</a>`,
      `<a href="https://afvalkalender.borsele.nl/afval/afvalkalender/2027/0000ZZ-12A.ics">iCal</a>`,
      `<a href="/afval/afvalkalender/2028/0000ZZ-12.ics">another address</a>`,
      `<a href="/afval/afvalkalender/2029/0000ZZ-12AB.ics">another unit</a>`,
      `<a href="/afval/afvalkalender/2030/0000ZZ-12A.ics.pdf">another kind</a>`
    ].join("\n")
      assert.deepStrictEqual(yield* Page.publishedYears(source, key, html), [2026, 2027])
      const problem = yield* Effect.flip(Page.publishedYears(source, key, "<html></html>"))
      assert.deepStrictEqual([problem._tag, problem.issue], ["PageProblem", "the result page links no calendar file for the address"])
    }))
})

describe("Goes's paths", () => {
  const source = Option.getOrThrow(Option.fromNullishOr(entry("goes").source))

  it("build the page and file URLs the site's own form sends residents to: joined, with a hyphen only between two digits", () => {
    assert.strictEqual(Page.pagePath(source, { postCode: "0000ZZ", houseNumber: "12", houseLetter: "A", addition: "" }), "/0000ZZ-12A.html")
    assert.strictEqual(Page.pagePath(source, { postCode: "0000ZZ", houseNumber: "12", houseLetter: "", addition: "3" }), "/0000ZZ-12-3.html")
    assert.strictEqual(Page.icsPath(source, { postCode: "0000ZZ", houseNumber: "12", houseLetter: "", addition: "3" }, 2027), "/2027/0000ZZ-12-3.ics")
    // A letter and an addition run together (19 December 2026: Goes's form sends every such unit there), never `12A-3`.
    assert.strictEqual(Page.pagePath(source, { postCode: "0000ZZ", houseNumber: "12", houseLetter: "A", addition: "3" }), "/0000ZZ-12A3.html")
    assert.strictEqual(Page.icsPath(source, { postCode: "0000ZZ", houseNumber: "12", houseLetter: "A", addition: "3" }, 2027), "/2027/0000ZZ-12A3.ics")
    assert.strictEqual(Page.pagePath(source, { postCode: "0000ZZ", houseNumber: "12", houseLetter: "A", addition: "BS" }), "/0000ZZ-12ABS.html")
    // An addition that starts with a letter runs on from the number (21 December 2026: Goes's form sends it there), never `12-B101`.
    assert.strictEqual(Page.pagePath(source, { postCode: "0000ZZ", houseNumber: "12", houseLetter: "", addition: "B101" }), "/0000ZZ-12B101.html")
    assert.strictEqual(Page.icsPath(source, { postCode: "0000ZZ", houseNumber: "12", houseLetter: "", addition: "B101" }, 2027), "/2027/0000ZZ-12B101.ics")
    assert.strictEqual(Page.pagePath(source, { postCode: "0000ZZ", houseNumber: "12", houseLetter: "", addition: "B" }), "/0000ZZ-12B.html")
  })

  it.effect("read exactly this unit's links: the bare number's or another unit's don't count", () =>
    Effect.gen(function*() {
      const key = { postCode: "0000ZZ", houseNumber: "12", houseLetter: "", addition: "3" }
      const html = [`<a href="/2026/0000ZZ-12.ics">`, `<a href="/2027/0000ZZ-12-3.ics">`, `<a href="/2028/0000ZZ-12-31.ics">`].join("\n")
      assert.deepStrictEqual(yield* Page.publishedYears(source, key, html), [2027])
    }))
})
