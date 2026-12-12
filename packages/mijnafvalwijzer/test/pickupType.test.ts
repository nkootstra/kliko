/**
 * Waste types: a code is never enough on its own, special collections are
 * never forced into a bin, and what is not a collection is left out.
 */
import { assert, describe, it } from "@effect/vitest"
import { PickupType } from "@kliko/core"
import * as Option from "effect/Option"
import { MawPickupType } from "../src/index.ts"

const key = (code: string, label: string, own: MawPickupType.Rules = {}) =>
  Option.match(MawPickupType.fromEntry({ code, label }, own), { onNone: () => "SKIP", onSome: PickupType.key })

describe("fromEntry", () => {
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
