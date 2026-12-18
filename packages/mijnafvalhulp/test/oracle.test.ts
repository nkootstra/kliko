/**
 * The live test's own readings of the calendar page (`oracle.ts`): the unit
 * its heading names, and the days its snapshot lists, read without the SDK.
 */
import { assert, describe, it } from "@effect/vitest"
import { Testing } from "../src/index.ts"
import { headingUnit, pageDays, shiftedByADay, whereItDiffers } from "./oracle.ts"

const home = (suffix?: string): Testing.FakeHome => ({
  postCode: "0000ZZ",
  houseNumber: 12,
  ...(suffix === undefined ? {} : { suffix }),
  street: "Teststraat",
  town: "Testdorp",
  tenant: Testing.TENANT,
  days: { "2027-01-04": ["GFT", "Papier"], "2027-01-11": ["PMD+"] }
})

describe("the oracle's reading of the calendar page", () => {
  it("names the unit the heading writes, against the one asked for", () => {
    const unit = { postCode: "0000ZZ", houseNumber: "12", suffix: "A" }
    assert.strictEqual(headingUnit(Testing.schedulePage(home("A")), unit), "same")
    assert.strictEqual(headingUnit(Testing.schedulePage(home("a")), unit), "same")
    assert.strictEqual(headingUnit(Testing.schedulePage(home()), unit), "bare")
    assert.strictEqual(headingUnit(Testing.schedulePage(home("B")), unit), "other")
    assert.strictEqual(headingUnit(Testing.schedulePage(home("A")), { ...unit, houseNumber: "1" }), "other")
    assert.strictEqual(headingUnit(Testing.schedulePage(home("A")), { ...unit, postCode: "0001ZZ" }), "other")
    assert.strictEqual(headingUnit(Testing.schedulePage(home("A1")), { ...unit, suffix: "A1" }), "same")
    assert.strictEqual(headingUnit("<html><body>Welkom</body></html>", unit), "none")
  })

  it("reads every product of every day from the calendar's snapshot alone", () => {
    assert.deepStrictEqual(pageDays(Testing.schedulePage(home("A"))), ["GFT|2027-01-04", "PMD+|2027-01-11", "Papier|2027-01-04"])
    assert.deepStrictEqual(pageDays(Testing.schedulePage({ ...home(), days: {} })), [])
    assert.isUndefined(pageDays("<html><body>Welkom</body></html>"))
  })

  it("says where a home's days differ: between page and file, or between Kliko and the page", () => {
    const page = ["GFT|2027-01-04", "Papier|2027-01-04"]
    // Kliko shows the page, the file differs: Afvalhulp disagrees with itself.
    assert.strictEqual(whereItDiffers({ shown: page, paged: page, filed: ["GFT|2027-01-04"] }), "page=file no; kliko=page yes; a day off 0 of 0")
    // The page and its file agree, Kliko differs: Kliko, or another unit's page.
    assert.strictEqual(
      whereItDiffers({ shown: ["GFT|2027-01-05"], paged: page, filed: page }),
      "page=file yes; kliko=page no; a day off 1 of 2"
    )
    assert.strictEqual(whereItDiffers({ shown: page, paged: undefined, filed: page }), "page=file unread; kliko=page unread; a day off 0 of 0")
  })

  it("counts missing days that are a day off under the same name", () => {
    assert.strictEqual(shiftedByADay(["GFT|2027-01-04", "Papier|2027-01-31"], ["GFT|2027-01-03", "Papier|2027-02-01", "PMD+|2027-01-30"]), 2)
    assert.strictEqual(shiftedByADay(["GFT|2027-01-04"], ["Papier|2027-01-05"]), 0)
  })
})
