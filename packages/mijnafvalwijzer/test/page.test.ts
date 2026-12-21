/**
 * Reading the page: what the parser relies on, what it ignores (cosmetic
 * changes, the month grid that repeats every date), and that anything
 * unexpected fails the page instead of yielding a partial or wrong calendar.
 */
import { assert, describe, it } from "@effect/vitest"
import { Upstream } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { Page, Testing } from "../src/index.ts"

const decode = (html: string) => Schema.decodeEffect(Page.PageFromHtml)(html)
const page = (entries: ReadonlyArray<Testing.FakeEntry>, town = "TESTDORP") =>
  Testing.renderPage("/nl/0000ZZ/1/", { street: "Teststraat", town, entries })
const entries: ReadonlyArray<Testing.FakeEntry> = [
  { date: "2026-12-15", code: "restafval", label: "Restafval" },
  { date: "2027-01-07", code: "papier", label: "Papier &amp; karton" },
  { date: "2027-01-12", code: "kerstbomen", label: "Kerstbomen" }
]

describe("PageFromHtml", () => {
  it.effect("reads the heading and every entry once, with the year from its section", () =>
    Effect.gen(function*() {
      const result = yield* decode(page(entries))
      assert.deepStrictEqual(result.heading, { street: "Teststraat", houseNumber: "1", postCode: "0000ZZ", city: "Testdorp" })
      assert.deepStrictEqual(Arr.map(result.entries, (e) => `${e.date} ${e.code} ${e.label}`), [
        "2026-12-15 restafval Restafval",
        "2027-01-07 papier Papier & karton",
        "2027-01-12 kerstbomen Kerstbomen"
      ])
    }))

  it.effect("ignores the month grid, which repeats every date outside the year sections", () =>
    Effect.gen(function*() {
      const html = page(entries)
      // The fake renders the grid too: each date appears twice in the page.
      assert.strictEqual(html.split("span-line-break").length - 1, 6)
      assert.strictEqual((yield* decode(html)).entries.length, 3)
    }))

  it.effect("a page without year sections has no calendar, which is not an error", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual((yield* decode(page([]))).entries, [])
    }))

  it.effect("reads a postcode written with a space and a town in mixed case", () =>
    Effect.gen(function*() {
      const html = page(entries).replace("0000ZZ Testdorp", "0000 ZZ Den Testdorp").replace(
        "0000ZZ TESTDORP",
        "0000 ZZ DEN TESTDORP"
      )
      const { heading } = yield* decode(html)
      assert.strictEqual(heading.postCode, "0000ZZ")
      assert.strictEqual(heading.city, "Den Testdorp")
    }))

  it.effect("a heading that names no town reads with a blank town, never a guessed one", () =>
    Effect.gen(function*() {
      const plain = yield* decode(page(entries).replace("0000ZZ TESTDORP", "0000ZZ"))
      assert.deepStrictEqual(plain.heading, { street: "Teststraat", houseNumber: "1", postCode: "0000ZZ", city: "" })
      const spaced = yield* decode(page(entries).replace("0000ZZ TESTDORP", "0000 ZZ"))
      assert.strictEqual(spaced.heading.postCode, "0000ZZ")
      assert.strictEqual(spaced.heading.city, "")
      // Initials and a title in the street stay part of the street.
      const initials = yield* decode(page(entries).replace("Teststraat 1 0000ZZ TESTDORP", "Mr. T.T. Teststraat 1 0000ZZ"))
      assert.deepStrictEqual(initials.heading, { street: "Mr. T.T. Teststraat", houseNumber: "1", postCode: "0000ZZ", city: "" })
    }))

  it.effect("survives cosmetic changes: attribute order, quotes, extra classes and attributes", () =>
    Effect.gen(function*() {
      const html = page(entries)
        .replaceAll("<div id=\"jaar-", "<div data-x=\"1\" class=\"ophaaldagen new\" id='jaar-")
        .replaceAll("\" class=\"ophaaldagen\" style", "' style")
        .replaceAll(/<a href="#waste-([a-z]+)" class="wasteInfoIcon" style="width: 100%" title="([^"]*)">/g,
          "<a title='$2' data-new=\"y\" href='#waste-$1' class=\"wasteInfoIcon v2\">")
        .replaceAll("<span class=\"span-line-break\">", "<span data-d=\"1\" class=\"text-sm span-line-break bold\">")
        .replace("<title>", "<title data-x=\"y\">")
      const result = yield* decode(html)
      assert.strictEqual(result.entries.length, 3)
      assert.strictEqual(result.entries[1]?.label, "Papier & karton")
    }))

  it.effect("an entry without a label keeps a blank label, never a guessed one", () =>
    Effect.gen(function*() {
      const html = page(entries).replaceAll(/ title="[^"]*"/g, "")
      const result = yield* decode(html)
      assert.deepStrictEqual(Arr.map(result.entries, (e) => e.label), ["", "", ""])
    }))

  const fails = (name: string, html: () => string, issue: RegExp) =>
    it.effect(name, () =>
      Effect.gen(function*() {
        const error = yield* Effect.flip(decode(html()))
        assert.match(error.message, issue)
        // What the SDK's UpstreamDecodeError says: the same fixed wording, never the page's address.
        const said = Upstream.issueOf(error)
        assert.match(said, issue)
        assert.notMatch(said, /Teststraat|0000|Testdorp/i)
      }))

  fails("fails on a date whose weekday disagrees with its year", () =>
    page(entries).replace("dinsdag 15 december", "woensdag 15 december"), /2026 date could not be read/)
  fails("fails on a date it cannot read", () =>
    page(entries).replace("donderdag 7 januari", "morgen"), /2027 date could not be read/)
  fails("fails on a year section cut off before it ends", () =>
    page(entries).slice(0, page(entries).indexOf("DESKTOP") - 30), /cut off/)
  fails("fails on a date outside any entry it can read", () =>
    page(entries).replace("href=\"#waste-papier\"", "href=\"#other-papier\""), /not in the expected form/)
  fails("fails without a heading", () => page(entries).replace(/<title>[\s\S]*<\/title>/, ""), /no heading/)
  fails("fails on a heading that names no town on a page with no calendar", () =>
    page([]).replace("0000ZZ TESTDORP", "0000ZZ"), /names no town and the page has no calendar/)
  fails("fails on a heading in another form", () =>
    page(entries).replace("De Afvalwijzer - Teststraat 1 0000ZZ", "Afvalkalender"), /heading is not in the expected form/)
})

describe("readDay", () => {
  it("needs a real day whose weekday agrees with the year", () => {
    assert.deepStrictEqual(Page.readDay({ year: 2027, text: "vrijdag 1 januari" }), Option.some("2027-01-01"))
    assert.deepStrictEqual(Page.readDay({ year: 2027, text: "  Vrijdag   1  Januari " }), Option.some("2027-01-01"))
    assert.isTrue(Option.isNone(Page.readDay({ year: 2028, text: "vrijdag 1 januari" })))
    assert.isTrue(Option.isNone(Page.readDay({ year: 2027, text: "maandag 30 februari" })))
    assert.isTrue(Option.isNone(Page.readDay({ year: 2027, text: "vrijdag 1 jan" })))
  })
})
