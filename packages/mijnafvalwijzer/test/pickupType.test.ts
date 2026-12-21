/**
 * Waste types: a code is never enough on its own, special collections are
 * never forced into a bin, and what is not a collection is left out.
 */
import { assert, describe, it } from "@effect/vitest"
import { PickupType } from "@kliko/core"
import * as Option from "effect/Option"
import { MawPickupType, Registry } from "../src/index.ts"

const key = (code: string, label: string, own: MawPickupType.Rules = {}) =>
  Option.match(MawPickupType.fromEntry({ code, label }, own), { onNone: () => "SKIP", onSome: PickupType.key })

describe("fromEntry", () => {
  it("puts out a KERBSIDE entry under the collector's own label, and never an unmapped one", () => {
    const own: MawPickupType.Rules = { "keukenafval|keukenafval": "KERBSIDE" }
    const kitchen = Option.getOrThrow(MawPickupType.fromEntry({ code: "keukenafval", label: "Keukenafval" }, own))
    assert.strictEqual(PickupType.key(kitchen), "Keukenafval")
    assert.isTrue(PickupType.isKerbside(kitchen))
    const unmapped = Option.getOrThrow(MawPickupType.fromEntry({ code: "keukenafval", label: "Keukenafval" }, {}))
    assert.isFalse(PickupType.isKerbside(unmapped))
    assert.isTrue(PickupType.isUnverified(unmapped))
  })


  it("maps reviewed code-and-label pairs, whatever the spacing and case", () => {
    assert.strictEqual(key("restafval", "Restafval"), "GREY")
    assert.strictEqual(key("gft", "  Groente, fruit en tuinafval "), "GREEN")
    assert.strictEqual(key("papier", "Oud papier & karton"), "PAPER")
    assert.strictEqual(key("pmd", "Plastic, Metalen en Drankkartons"), "PACKAGES")
    assert.strictEqual(key("kerstbomen", "Kerstboom"), "TREE")
  })

  it("reads one code by its label: takken is branches, a drop-off truck, or unknown", () => {
    assert.strictEqual(key("takken", "Takken"), "BRANCHES")
    assert.strictEqual(key("takken", "Mobiel Scheidingsstation"), "MOBILE_DROP_OFF")
    assert.strictEqual(key("takken", "KCA Wagen"), "MOBILE_DROP_OFF") // the chemical-waste truck: brought, not put out
    assert.strictEqual(key("takken", "Tuinafval"), "Tuinafval")
  })

  it("never maps a known code with a label nobody reviewed", () => {
    assert.strictEqual(key("restafval", "Restafval en luiers"), "Restafval en luiers")
    assert.strictEqual(key("keukenafval", "VET-goed"), "VET-goed")
    assert.strictEqual(key("gkbp", "Grof en klein brandbaar"), "Grof en klein brandbaar")
  })

  it("reads Midden-Groningen's PMD bag and paper bin from its own rules, and leaves its rounds on request unverified", () => {
    const middenGroningen = Registry.entries.find((entry) => entry.id === "middengroningen")
    assert.isDefined(middenGroningen, "Midden-Groningen is a registry entry")
    const own = middenGroningen?.types ?? {}
    assert.strictEqual(key("plastic", "Plastic", own), "PACKAGES")
    assert.strictEqual(key("papier", "Oud papier", own), "PAPER")
    // Only Midden-Groningen's own rules say so: elsewhere these labels stay unverified.
    assert.strictEqual(key("plastic", "Plastic"), "Plastic")
    assert.strictEqual(key("papier", "Oud papier"), "Oud papier")
    // Collected only on request, for a fee: never a bin.
    assert.strictEqual(key("takken", "Takkenroute", own), "Takkenroute")
    assert.strictEqual(key("grofvuil", "Grofvuil", own), "Grofvuil")
  })

  it("reads Oss's PMD bag from its own rule only", () => {
    const oss = Registry.entries.find((entry) => entry.id === "oss")
    assert.isDefined(oss, "Oss is a registry entry")
    assert.strictEqual(key("plastic", "PMD", oss?.types ?? {}), "PACKAGES")
    assert.strictEqual(key("plastic", "PMD"), "PMD")
  })

  it("reads Beesel's chemical-waste days as brought to a hand-in point, and leaves its scrap metal unverified", () => {
    const beesel = Registry.entries.find((entry) => entry.id === "beesel")
    assert.isDefined(beesel, "Beesel is a registry entry")
    const own = beesel?.types ?? {}
    assert.strictEqual(key("kga", "KCA Beesel", own), "MOBILE_DROP_OFF")
    assert.strictEqual(key("kca", "KCA Offenbeek", own), "MOBILE_DROP_OFF")
    // Only Beesel's own rules say so.
    assert.strictEqual(key("kga", "KCA Beesel"), "KCA Beesel")
    // At the door in some villages, by registration elsewhere, brought in October: never a bin, never left out.
    const scrap = Option.getOrThrow(MawPickupType.fromEntry({ code: "gkbp", label: "Oud ijzer" }, own))
    assert.deepStrictEqual([PickupType.key(scrap), PickupType.isUnverified(scrap)], ["Oud ijzer", true])
  })

  it("leaves Meierijstad's new rounds unverified: never a bin, never left out", () => {
    const meierijstad = Registry.entries.find((entry) => entry.id === "meierijstad")
    assert.isDefined(meierijstad, "Meierijstad is a registry entry")
    const own = meierijstad?.types ?? {}
    const unverified = (code: string, label: string) => {
      const type = Option.getOrThrow(MawPickupType.fromEntry({ code, label }, own))
      return [PickupType.key(type), PickupType.isUnverified(type)]
    }
    // dhm is Oldambt's "Retourstoffen" (KERBSIDE): the code alone must not carry that over.
    assert.deepStrictEqual(unverified("dhm", "Spullen stroom"), ["Spullen stroom", true])
    assert.deepStrictEqual(unverified("luiers", "Luier- en incontinentiemateriaal"), ["Luier- en incontinentiemateriaal", true])
    // tuinafval is left out only as "Tuinafval / brengen" or "compostdag".
    assert.deepStrictEqual(unverified("tuinafval", "Tuinafval"), ["Tuinafval", true])
  })

  it("shows an unlabelled entry by its code", () => {
    assert.strictEqual(key("grofvuil", "  "), "grofvuil")
  })

  it("leaves out what is not a collection at the address", () => {
    assert.strictEqual(key("kcalocatie", "KCA / gemeentewerf"), "SKIP")
    assert.strictEqual(key("milieustraat_gesloten", "Milieustraat gesloten"), "SKIP")
    assert.strictEqual(key("tuinafval", "Tuinafval / brengen"), "SKIP")
  })

  it("a municipality's own rule wins over the shared ones", () => {
    assert.strictEqual(key("takken", "Takken", { "takken|takken": "MOBILE_DROP_OFF" }), "MOBILE_DROP_OFF")
    assert.strictEqual(key("grofvuil", "Grofvuil", { "grofvuil|grofvuil": "SKIP" }), "SKIP")
  })
})
