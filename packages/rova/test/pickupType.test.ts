/**
 * ROVA's streams on Kliko's types: every pair seen live maps to its type, the
 * GRIP-wagen is never a bin, and anything else keeps ROVA's own name.
 */
import { assert, describe, it } from "@effect/vitest"
import { PickupType } from "@kliko/core"
import { RovaPickupType } from "../src/index.ts"

const keyOf = (code: string, title: string) => PickupType.key(RovaPickupType.fromWasteType({ code, title }))

describe("fromWasteType", () => {
  it.each([
    ["RST", "Restafval", "GREY"],
    ["GFT", "Gft", "GREEN"],
    ["GFT-EM", "Gft in emmers", "GREEN"],
    ["PMD", "Pmd", "PACKAGES"],
    ["PMDZAK", "Pmd in zakken", "PACKAGES"],
    ["PAP", "Oud papier en karton", "PAPER"],
    ["LOSPAP", "Los  papier ", "PAPER"]
  ])("%s %s is %s", (code, title, key) => assert.strictEqual(keyOf(code, title), key))

  it.each([
    ["GRIP", "GRIP-wagen"],
    ["GRIPWAGEN", "Grondstoffen Inleverpunt"],
    ["XYZ", "GRIP wagen"],
    ["XYZ", "Grip-wagen bij u in de buurt"]
  ])("%s %s is a mobile drop-off, not a bin", (code, title) =>
    assert.isFalse(PickupType.isKerbside(RovaPickupType.fromWasteType({ code, title }))))

  it("does not take a word that merely contains 'grip' for the GRIP-wagen", () =>
    assert.strictEqual(keyOf("XYZ", "Inbegrip van snoeiafval"), "Inbegrip van snoeiafval"))

  it("keeps a known code under another name, and an unknown code, as ROVA names them", () => {
    assert.strictEqual(keyOf("GFT", "Snoeiafval"), "Snoeiafval")
    assert.strictEqual(keyOf("TEX", "Textiel"), "Textiel")
    assert.strictEqual(keyOf("KER", " "), "KER")
  })
})
