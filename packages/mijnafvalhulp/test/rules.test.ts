/**
 * The pure rules: how a product becomes a type, how the pages are read (the
 * address against the one asked for, the token, the refusals, the form's
 * redirect), and that the registry holds.
 */
import { assert, describe, it } from "@effect/vitest"
import { PickupType } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Option from "effect/Option"
import { AfvalhulpPickupType, Coverage, Page, Registry, Testing, Wire } from "../src/index.ts"
import { submittedOf } from "../src/operations/session.ts"

const terneuzen = Registry.entries[0]

describe("pickup types", () => {
  it("maps Terneuzen's products: GFT, paper, and the grey container with PMD in it", () => {
    assert.deepStrictEqual(
      Arr.map(["GFT", "Papier", "PMD+"], (p) => PickupType.key(AfvalhulpPickupType.fromProduct(terneuzen.products, p))),
      ["GREEN", "PAPER", "GREY_PACKAGES"]
    )
  })

  it("never tells anyone to put out a product no rule covers", () => {
    for (const product of ["Kerstbomen", "PMD", "gft", "Restafval"]) {
      const type = AfvalhulpPickupType.fromProduct(terneuzen.products, product)
      assert.isTrue(PickupType.isUnverified(type), product)
      assert.isFalse(PickupType.isKerbside(type), product)
      assert.strictEqual(PickupType.key(type), product)
    }
  })
})

describe("addresses as Afvalhulp writes them", () => {
  const key = { postCode: "0000ZZ", houseNumber: "12" }
  const read = (text: string) => Option.getOrUndefined(Page.readWritten(text, key))

  it("reads the street, the letter and addition, and the town", () => {
    assert.deepStrictEqual(read("Teststraat 12, 0000ZZ, Testdorp"), { street: "Teststraat", suffix: "", city: "Testdorp" })
    assert.deepStrictEqual(read("Teststraat 12-a, 0000ZZ, Testdorp"), { street: "Teststraat", suffix: "A", city: "Testdorp" })
    assert.deepStrictEqual(read("Teststraat 12-A-2, 0000ZZ, Testdorp"), { street: "Teststraat", suffix: "A2", city: "Testdorp" })
    assert.deepStrictEqual(read("Teststraat  12-&#039;A,  0000ZZ, Testdorp"), undefined)
  })

  it("never reads a street ending in digits as the number", () => {
    assert.deepStrictEqual(read("Plein 1945 12, 0000ZZ, Testdorp"), { street: "Plein 1945", suffix: "", city: "Testdorp" })
    assert.deepStrictEqual(read("Plein 12 3, 0000ZZ, Testdorp"), undefined)
  })

  it("reads nothing for another number or postcode", () => {
    for (const text of ["Teststraat 13, 0000ZZ, Testdorp", "Teststraat 120, 0000ZZ, Testdorp", "Teststraat 12, 0000ZY, Testdorp", "Teststraat 12A, 0000ZZ, Testdorp", ""]) {
      assert.isUndefined(read(text), text)
    }
  })

  it("reads the calendar page's heading, title and snapshots", () => {
    const page = Option.getOrUndefined(Page.readPage(Testing.schedulePage(Testing.defaultHomes[1]!)))
    assert.strictEqual(page?.heading, "Teststraat 1-A, 0000ZZ, Testdorp")
    assert.strictEqual(page?.tenant, "Gemeente Terneuzen")
    assert.strictEqual(page?.snapshots.length, 2)
    assert.isTrue(Option.isNone(Page.readPage("<title>Ledigingsschema – Gemeente Terneuzen – Afvalhulp</title>")))
  })
})

describe("the form", () => {
  it("reads the CSRF token, and nothing that is not one", () => {
    assert.deepStrictEqual(Page.readToken(`<input type="hidden" name="_token" value="${Testing.TOKEN}" autocomplete="off">`), Option.some(Testing.TOKEN))
    assert.isTrue(Option.isNone(Page.readToken(`<input type="hidden" name="_token" value="short">`)))
    assert.isTrue(Option.isNone(Page.readToken(`<input type="hidden" name="other" value="${Testing.TOKEN}">`)))
  })

  it("reads only Afvalhulp's own two refusals, across line breaks and markup", () => {
    assert.deepStrictEqual(Page.readRefusal(`<p class="x">\n ${Wire.UNKNOWN_ADDRESS_MESSAGE.replace(", en", ",\n   en")}</p>`), Option.some("Unknown"))
    assert.deepStrictEqual(Page.readRefusal(`<p>${Wire.NOT_SERVED_MESSAGE}</p>`), Option.some("NotServed"))
    assert.isTrue(Option.isNone(Page.readRefusal("<p>We kunnen dit adres niet vinden.</p>")))
    assert.isTrue(Option.isNone(Page.readRefusal(`<p>${Wire.UNKNOWN_ADDRESS_MESSAGE} ${Wire.NOT_SERVED_MESSAGE}</p>`)))
  })

  it("knows only two redirects: the host's root (accepted) and the form (refused)", () => {
    assert.deepStrictEqual(submittedOf("https://mijn.afvalhulp.nl"), Option.some("Accepted"))
    assert.deepStrictEqual(submittedOf("https://mijn.afvalhulp.nl/"), Option.some("Accepted"))
    assert.deepStrictEqual(submittedOf("https://mijn.afvalhulp.nl/postcode"), Option.some("Refused"))
    for (const location of [undefined, "", "/", "/postcode", "https://mijn.afvalhulp.nl.example/", "http://mijn.afvalhulp.nl", "https://mijn.afvalhulp.nl/pickup-schedule"]) {
      assert.isTrue(Option.isNone(submittedOf(location)), String(location))
    }
  })
})

describe("the registry", () => {
  it("serves Terneuzen under its own title, with an attribution naming Afvalhulp, OMS and the municipality", () => {
    assert.strictEqual(Registry.entries.length, 1)
    assert.strictEqual(terneuzen.id, "terneuzen")
    assert.strictEqual(terneuzen.tenant, "Gemeente Terneuzen")
    assert.deepStrictEqual(Arr.map(terneuzen.served, (m) => m.code), ["0715"])
    assert.match(terneuzen.attribution, /Afvalhulp/)
    assert.match(terneuzen.attribution, /OMS/)
    assert.match(terneuzen.attribution, /Gemeente Terneuzen/)
    // Terneuzen publishes no put-out rule.
    assert.deepStrictEqual(terneuzen.putOut, {})
  })

  it("is the coverage list's source", () => {
    assert.deepStrictEqual(Arr.map(Coverage.entries, (e) => e.name), ["Gemeente Terneuzen"])
    assert.strictEqual(Coverage.entries[0]?.platform, "Afvalhulp")
  })
})
