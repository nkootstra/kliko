/**
 * The pure rules: how a stream code becomes a type, how an address Circulus
 * writes is read against the one asked for, and that the registry holds.
 */
import { assert, describe, it } from "@effect/vitest"
import { PickupType } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Option from "effect/Option"
import { CirculusPickupType, Coverage, Page, Registry } from "../src/index.ts"

describe("pickup types", () => {
  it("maps the containers and the tree round to known types", () => {
    assert.deepStrictEqual(
      Arr.map(["REST", "GFT", "PAP", "PMD", "KERST"], (c) => PickupType.key(CirculusPickupType.fromCode(c))),
      ["GREY", "GREEN", "PAPER", "PACKAGES", "TREE"]
    )
  })

  it("shows the BEST-tas round as a collection at the road under Circulus's name", () => {
    const best = CirculusPickupType.fromCode("BEST")
    assert.isTrue(PickupType.isKerbside(best))
    assert.strictEqual(PickupType.key(best), "BEST-tas")
  })

  it("never tells anyone to put out a collection on request or an unknown code", () => {
    for (const code of ["BESTAFR", "GFTAFR", "RESTAFR", "NIEUW"]) {
      const type = CirculusPickupType.fromCode(code)
      assert.isTrue(PickupType.isUnverified(type), code)
      assert.isFalse(PickupType.isKerbside(type), code)
    }
    assert.strictEqual(PickupType.key(CirculusPickupType.fromCode("GFTAFR")), "GFT op maat")
    assert.strictEqual(PickupType.key(CirculusPickupType.fromCode("RESTAFR")), "Restafval op maat")
    assert.strictEqual(PickupType.key(CirculusPickupType.fromCode("NIEUW")), "NIEUW")
  })
})

describe("addresses as Circulus writes them", () => {
  const key = { postCode: "0000ZZ", houseNumber: "12" }

  it("reads the street, letter and addition, and town", () => {
    assert.deepStrictEqual(Page.readWritten("Teststraat 12 A 2, 0000ZZ TESTDORP", key), Option.some({
      street: "Teststraat",
      suffix: "A2",
      city: "Testdorp"
    }))
    assert.deepStrictEqual(Page.readWritten("Teststraat 12, 0000 ZZ Testdorp", key), Option.some({
      street: "Teststraat",
      suffix: "",
      city: "Testdorp"
    }))
  })

  it("never takes a street ending in digits, another number or another postcode for the address", () => {
    assert.deepStrictEqual(Page.readWritten("Laan 1940 12, 0000ZZ TESTDORP", key), Option.some({ street: "Laan 1940", suffix: "", city: "Testdorp" }))
    assert.isTrue(Option.isNone(Page.readWritten("Teststraat 120, 0000ZZ TESTDORP", key)))
    assert.isTrue(Option.isNone(Page.readWritten("Teststraat 1, 0000ZZ TESTDORP", key)))
    assert.isTrue(Option.isNone(Page.readWritten("Teststraat 12, 0000ZY TESTDORP", key)))
  })

  it("decodes entities and keeps a town written in mixed case", () => {
    assert.deepStrictEqual(
      Page.readWritten("Burg. &#039;s-Gravenweg 12, 0000ZZ &#039;s-Heerenberg", key),
      Option.some({ street: "Burg. 's-Gravenweg", suffix: "", city: "'s-Heerenberg" })
    )
    assert.strictEqual(Page.townCase("DE STEEG"), "De Steeg")
  })

  it("reads the heading and municipality of the calendar page, and nothing else", () => {
    assert.deepStrictEqual(
      Page.readPage(`<h3>Kalender: <span>Teststraat 12, 0000ZZ Testdorp</span></h3><div data-municipality-id="13">`),
      Option.some({ heading: "Teststraat 12, 0000ZZ Testdorp", municipalityId: 13 })
    )
    assert.isTrue(Option.isNone(Page.readPage("<h3>Kalender: <span>Teststraat 12</span></h3>")))
    assert.isTrue(Option.isNone(Page.readPage(`<div data-municipality-id="2">`)))
  })
})

describe("registry", () => {
  const { registry } = Registry

  it("lists each municipality and each Circulus number once", () => {
    const codes = Arr.map(registry.served, (s) => s.municipality.code)
    const ids = Arr.map(registry.served, (s) => s.circulusId)
    assert.strictEqual(Arr.dedupe(codes).length, codes.length)
    assert.strictEqual(Arr.dedupe(ids).length, ids.length)
    for (const e of registry.excluded) assert.notInclude(codes, e.municipality.code)
  })

  it("is one coverage entry", () => {
    assert.strictEqual(Coverage.entries[0]?.served.length, registry.served.length)
  })
})
