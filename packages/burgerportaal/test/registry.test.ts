/**
 * The registry: one entry per organisation, distinct ids, nothing served or
 * claimed as proven before a live test, and every code table well formed.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Arr from "effect/Array"
import { Registry } from "../src/index.ts"

describe("registry", () => {
  it("lists each organisation once, by collector id and by BurgerPortaal's id", () => {
    const ids = Arr.map(Registry.entries, (e) => e.id)
    const organisations = Arr.map(Registry.entries, (e) => e.organisationId)
    assert.strictEqual(Arr.dedupe(ids).length, ids.length)
    assert.strictEqual(Arr.dedupe(organisations).length, organisations.length)
  })

  it("serves nothing before its live test (only RMN, Assen, BAT, Breda, BAR-Afvalbeheer and Leiden have passed one), and calls no empty calendar 'no kerbside pickups' until proven", () => {
    for (const entry of Registry.entries) {
      assert.strictEqual(entry.emptyCalendar, "Unproven", entry.id)
      if (entry.id === "rmn") continue // see rmn.test.ts
      if (entry.id === "gemeente-assen") continue // see assen.test.ts
      if (entry.id === "bat") continue // see bat.test.ts
      if (entry.id === "gemeente-breda") continue // see breda.test.ts
      if (entry.id === "bar-afvalbeheer") continue // see bar.test.ts
      if (entry.id === "gemeente-leiden") continue // see leiden.test.ts
      assert.deepStrictEqual(entry.served, [], entry.id)
      assert.deepStrictEqual(entry.starts, [], entry.id)
    }
  })

  it("maps a code only for an organisation that serves a municipality", () => {
    for (const entry of Registry.entries) {
      // Utrecht's, Groningen's and Nijkerk's codes come from their admission runs, kept while they are left out (see VERIFICATION.md).
      const kept = entry.id === "gemeente-utrecht" || entry.id === "gemeente-groningen" || entry.id === "gemeente-nijkerk"
      if (entry.served.length === 0 && !kept) assert.deepStrictEqual(entry.codes, {}, entry.id)
    }
  })

  it("leaves Utrecht out with its reason, the owner's decision pending, and keeps its code table", () => {
    const utrecht = Registry.entries.find((e) => e.id === "gemeente-utrecht")
    assert.deepStrictEqual(utrecht?.served, [])
    assert.deepStrictEqual(Arr.map(utrecht?.excluded ?? [], (x) => x.municipality.code), ["0344"])
    assert.include(utrecht?.excluded[0]?.reason ?? "", "3 of 56 sampled homes list days this year only")
    assert.deepStrictEqual(utrecht?.codes, { GFT: "GREEN", PK: "PAPER", RST: "GREY", KERST: "TREE" })
  })

  it("points every organisation at its own page on 21south's portal, and Nijkerk, which links no portal, at its own calendar page", () => {
    for (const entry of Registry.entries) {
      if (entry.id === "gemeente-nijkerk") {
        assert.strictEqual(entry.website, "https://www.nijkerk.eu/afvalkalender")
        continue
      }
      assert.match(entry.website, /^https:\/\/21burgerportaal\.mendixcloud\.com\/p\/[a-z]+\/landing\/$/, entry.id)
    }
  })
})
