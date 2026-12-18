/**
 * The HTML readers: a named address counts only for exactly the unit asked
 * for, the refusal only in the site's own words on its own form, and year
 * tabs only by their labels.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Option from "effect/Option"
import { Page, Testing } from "../src/index.ts"

const unit = (houseNumber: string, houseLetter = "", addition = ""): Page.Unit => ({ postCode: "0000ZZ", houseNumber, houseLetter, addition })
const named = (line: string, place = "0000 ZZ Testdorp"): Page.Named => ({ line, place })
const ok = (n: Page.Named, u: Page.Unit) => Option.isSome(Page.matches(n, u))

describe("matches", () => {
  it("takes the unit as the page writes it, and as the printable calendar does", () => {
    assert.isTrue(ok(named("Teststraat 12"), unit("12")))
    assert.isTrue(ok(named("Teststraat 12 A 3"), unit("12", "A", "3")))
    assert.isTrue(ok(named("Teststraat 12A 3"), unit("12", "A", "3")))
    assert.isTrue(ok(named("Teststraat 12 a"), unit("12", "A")))
    assert.deepStrictEqual(Page.matches(named("Laan 1945 12"), unit("12")), Option.some({ street: "Laan 1945", town: "Testdorp" }))
  })

  it("finds the number wherever it stands on its own: in the addition, or in the street's name", () => {
    assert.deepStrictEqual(Page.matches(named("Teststraat 5 5"), unit("5", "", "5")), Option.some({ street: "Teststraat", town: "Testdorp" }))
    assert.deepStrictEqual(Page.matches(named("Teststraat 12 A 12"), unit("12", "A", "12")), Option.some({ street: "Teststraat", town: "Testdorp" }))
    assert.deepStrictEqual(Page.matches(named("Teststraat 12A 12"), unit("12", "A", "12")), Option.some({ street: "Teststraat", town: "Testdorp" }))
    assert.deepStrictEqual(Page.matches(named("Laan 5 5"), unit("5")), Option.some({ street: "Laan 5", town: "Testdorp" }))
    assert.isFalse(ok(named("Teststraat 12 A 12"), unit("12", "A")))
  })

  it("refuses another unit, a dropped or added suffix, another number or another postcode", () => {
    assert.isFalse(ok(named("Teststraat 12"), unit("12", "A")))
    assert.isFalse(ok(named("Teststraat 12 A"), unit("12")))
    assert.isFalse(ok(named("Teststraat 12 A 3"), unit("12", "A")))
    assert.isFalse(ok(named("Teststraat 12 B"), unit("12", "A")))
    assert.isFalse(ok(named("Teststraat 123"), unit("12")))
    assert.isFalse(ok(named("Teststraat 12", "0000 ZY Testdorp"), unit("12")))
    assert.isFalse(ok(named("12"), unit("12")))
  })
})

describe("the calendar page", () => {
  const [home] = Testing.defaultHomes
  if (home === undefined) throw new Error("the fake has a home")
  const page = Testing.calendarPage(home, Testing.defaultMontferland, 2026)

  it("names the address in its 'Uw adres' block", () => {
    assert.deepStrictEqual(Page.namedAddress(page), Option.some(named("Teststraat 1")))
  })

  it("offers its year tabs by label, never by control id", () => {
    assert.deepStrictEqual(Page.yearTabs(page), Option.some([
      { year: 2025, target: "ctl00$content$bt2022" },
      { year: 2026, target: "ctl00$content$bt2023" },
      { year: 2027, target: "ctl00$content$bt2024" }
    ]))
  })

  it("a page with one label twice has no tabs the SDK trusts", () => {
    assert.isTrue(Option.isNone(Page.yearTabs(page.replace(">2025<", ">2026<"))))
  })
})

describe("isRefusal", () => {
  const form = `<form>${["__VIEWSTATE", "__VIEWSTATEGENERATOR", "__EVENTVALIDATION"].map((n) => `<input type="hidden" name="${n}" id="${n}" value="x" />`).join("")}`

  it("is the form with the site's own words", () => {
    assert.isTrue(Page.isRefusal(`${form}<span>&nbsp;&nbsp;${Page.REFUSAL}</span></form>`))
  })

  it("is not the form without them, nor the words without the form", () => {
    assert.isFalse(Page.isRefusal(`${form}</form>`))
    assert.isFalse(Page.isRefusal(`<p>${Page.REFUSAL}</p>`))
  })
})
