/**
 * The rows diagnostic (`rows.ts`) tells where a unit sits in the data API's rows in counts, field names and shapes,
 * and never repeats a value: not the unit, not the street, not an id.
 */
import { assert, describe, it } from "@effect/vitest"
import { describeRows, shapeOf } from "./rows.ts"

const unit = { postCode: "0000ZZ", houseNumber: 7, houseLetter: "", addition: "12" }
const row = (fields: Record<string, unknown>) => ({
  addressId: "id-secret",
  zipcode: "0000ZZ",
  street: "Teststraat",
  city: "Testdorp",
  housenumber: 7,
  municipalityId: "0613",
  addition: "",
  ...fields
})

describe("rows diagnostic", () => {
  it("names shapes, never values", () => {
    assert.strictEqual(shapeOf("a-12"), "LDD")
    assert.strictEqual(shapeOf(""), "empty")
  })

  it("tells a unit missing from the rows from one in another field or format, and repeats no value", () => {
    const missing = describeRows([row({}), row({ addition: "3" })], unit)
    assert.strictEqual(
      missing,
      "raw additions of those rows absent (shapes ), 0 distinct coordinates; the register: 0 units under the number, 0 with the unit's letter and addition once joined (); 2 rows (2 with the number, 1 postcodes); 0 rows with the unit's addition (0 with its postcode, 0 with its number, 0 distinct address ids, 0 distinct street, town and municipality); fields addition,addressId,city,housenumber,municipalityId,street,zipcode; addition shapes D,empty against DD; the unit exactly in no field; inside no field"
    )
    const elsewhere = describeRows([row({ addition: "", extra: "12" })], unit)
    assert.include(elsewhere, "the unit exactly in extra")
    const padded = describeRows([row({ addition: "0012" })], unit)
    assert.include(padded, "addition shapes DDDD against DD")
    assert.include(padded, "inside addition")
    // Two rows that look alike once normalised, but not as sent; and two register units that join to the same suffix.
    const twoForms = describeRows(
      [row({ addition: "A12", latitude: 1, longitude: 2 }), row({ addition: "A-12", latitude: 1, longitude: 3 })],
      { ...unit, houseLetter: "A" },
      [{ houseNumber: "7", houseLetter: "A", addition: "12" }, { houseNumber: "7", houseLetter: "", addition: "A12" }, { houseNumber: "8", houseLetter: "A", addition: "12" }]
    )
    assert.include(twoForms, "raw additions of those rows differ (shapes L-DD,LDD), 2 distinct coordinates")
    assert.include(twoForms, "the register: 2 units under the number, 2 with the unit's letter and addition once joined (letter L addition DD; letter none addition LDD)")
    for (const text of [missing, elsewhere, padded, twoForms]) {
      for (const secret of ["id-secret", "Teststraat", "Testdorp", "0000ZZ", "0613", "12"]) assert.notInclude(text, secret)
    }
  })
})
