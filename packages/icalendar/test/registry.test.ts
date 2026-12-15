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
  it("serves Borsele alone, lists each collector id once, and never serves what it excludes", () => {
    assert.deepStrictEqual(served, ["0654"])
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
        ["iCalendar", "Gemeente Goes", 0, 1],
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

  it("credits the municipality on every entry", () => {
    for (const e of Registry.entries) assert.include(e.attribution, e.name)
  })
})

describe("Borsele's paths", () => {
  const source = Option.getOrThrow(Option.fromNullishOr(entry("borsele").source))
  const key = { postCode: "0000ZZ", houseNumber: "12", houseLetter: "A" }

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
